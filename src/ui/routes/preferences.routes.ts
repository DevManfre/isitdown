import { readdirSync } from "node:fs";
import { Router } from "express";
import { z } from "zod";
import { availableLocales as notificationLocales } from "../../core/i18n/index.ts";
import {
  accentColor,
  INSTANCE_NAME_MAX,
  logoUrl,
  readSettings,
  writeSettings,
} from "../dbSettings.ts";
import { DEMO_REFUSAL, demoMode, VISITOR_PREFERENCES } from "../demoMode.ts";
import { THEME_MODES } from "../themeModes.ts";
import type { UiRuntimeCore } from "../runtime.ts";

/**
 * A manual fleet or group order — roadmap 4.24. Distinct slugs only: a
 * duplicate would rank one provider twice, and a comma would split into two
 * once stored (see `slugListSetting`). Capped well above any real fleet.
 */
const slugOrder = z
  .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a lowercase slug"))
  .max(1000)
  .refine((ids) => new Set(ids).size === ids.length, { message: "must not repeat an id" });

const LOCALES_DIR = new URL("../web/locales/", import.meta.url);

/**
 * Dashboard locales are whatever catalogs are on disk, so adding a language is
 * dropping in one JSON file — no code change, which is the rule the i18n design
 * sets for itself.
 */
export function availableUiLocales(): string[] {
  return readdirSync(LOCALES_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
}

/**
 * Theme and locale preferences, plus the catalog endpoint the dashboard loads.
 *
 * The UI locale and the notification locale are separate fields on purpose: an
 * operator can read an English dashboard and receive Italian alerts.
 */
/** Whether a stored value is one this runtime can actually format a date in. */
export function isTimeZone(value: string): boolean {
  if (value === "auto") return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function preferencesRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();
  const uiLocales = availableUiLocales();

  const patchSchema = z.object({
    theme: z.enum(THEME_MODES).optional(),
    accentColor: accentColor.optional(),
    instanceName: z.string().trim().max(INSTANCE_NAME_MAX).optional(),
    logoUrl: logoUrl.optional(),
    uiLocale: z.enum(uiLocales as [string, ...string[]]).optional(),
    notificationLocale: z
      .enum(notificationLocales as unknown as [string, ...string[]])
      .optional(),
    mapView: z.enum(["off", "map", "globe"]).optional(),
    density: z.enum(["comfortable", "compact"]).optional(),
    wizardDone: z.boolean().optional(),
    tourSeen: z.boolean().optional(),
    fleetOrder: slugOrder.optional(),
    groupOrder: slugOrder.optional(),
    // Validated against the runtime's own zone table rather than a hand-kept
    // list: "is this a zone?" is a question Intl can answer exactly, and a
    // preference that stores a name nothing can format is a dashboard of
    // Invalid Dates.
    timeZone: z
      .string()
      .max(64)
      .refine(isTimeZone, {
        message: 'must be "auto" or an IANA time zone name',
      })
      .optional(),
    // Roadmap 4.4. Null clears it, which brings the next visit back to "first
    // visit": nothing to recount, only a time to start from.
    lastSeenAt: z.string().datetime().nullable().optional(),
    // Roadmap 10.15. Null clears it, so the card comes back as on a fresh install.
    seenVersion: z.string().regex(/^\d+\.\d+\.\d+$/, "must be a version like 2.68.0").nullable().optional(),
  });

  const current = () => {
    const settings = readSettings(runtime.db, runtime.logger);
    return {
      theme: settings.theme,
      accentColor: settings.accentColor,
      instanceName: settings.instanceName,
      logoUrl: settings.logoUrl,
      uiLocale: settings.uiLocale,
      notificationLocale: settings.notificationLocale,
      mapView: settings.mapView,
      density: settings.density,
      fleetOrder: settings.fleetOrder,
      groupOrder: settings.groupOrder,
      wizardDone: settings.wizardDone,
      tourSeen: settings.tourSeen,
      timeZone: settings.timeZone,
      lastSeenAt: settings.lastSeenAt === "" ? null : settings.lastSeenAt,
      seenVersion: settings.seenVersion === "" ? null : settings.seenVersion,
    };
  };

  router.get("/api/preferences", (_req, res) => {
    res.json(current());
  });

  router.patch("/api/preferences", (req, res) => {
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          message: parsed.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; "),
        },
      });
      return;
    }
    const reason = runtime.managed.refusesSettings(Object.keys(parsed.data));
    if (reason !== null) {
      res.status(409).json({ error: { message: reason } });
      return;
    }
    // Roadmap 10.12: answered as if saved, and not saved — the next visitor of
    // the public demo must not open it in this one's language.
    if (demoMode(runtime.env)) {
      if (Object.keys(parsed.data).some((key) => !VISITOR_PREFERENCES.has(key))) {
        res.status(403).json({ error: { message: DEMO_REFUSAL } });
        return;
      }
      res.json({ ...current(), ...parsed.data });
      return;
    }
    const { lastSeenAt, seenVersion, ...rest } = parsed.data;
    writeSettings(runtime.db, {
      ...rest,
      ...(lastSeenAt === undefined ? {} : { lastSeenAt: lastSeenAt ?? "" }),
      ...(seenVersion === undefined ? {} : { seenVersion: seenVersion ?? "" }),
    });
    res.json(current());
  });

  return router;
}
