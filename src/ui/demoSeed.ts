import type { DatabaseSync } from "node:sqlite";
import type { Adapter, IncidentUpdate, ServiceRef } from "../core/adapter.interface.ts";
import type { Logger } from "../core/logger.ts";
import type { NormalizedStatus, OverallStatus } from "../core/types.ts";
import { CATALOG } from "../adapters/catalog.ts";
import { getAdapter, registerAdapter } from "../adapters/index.ts";
import { serviceDefinitionSchema } from "../core/config.schema.ts";
import { savepoint } from "./db/open.ts";
import { insertService } from "./dbServices.ts";
import { demoMode } from "./demoMode.ts";

/**
 * A fleet with a past — roadmap 10.13.
 *
 * `DEMO_SEED=true` writes ninety days of history into an empty database: a
 * dozen catalog providers, a sample every poll, incidents that open, get
 * identified, monitored and resolved, maintenance windows, chart annotations
 * and a delivery log. For the public demo, the documentation's screenshots,
 * and anyone who wants to see the dashboard without waiting three months.
 *
 * Everything comes from one seeded generator (`DEMO_SEED_VALUE`, 42 unless
 * set) and one anchor instant, so the same seed at the same anchor writes the
 * same database byte for byte. The anchor is the boot's own clock, floored to
 * the poll interval, and kept in the database: the demo adapter below reads
 * the same plan again after a restart.
 *
 * The seeded providers do not poll their real pages: they read the plan
 * through the `demo` adapter, which carries the timeline on past the anchor —
 * the incident that is open at seed time resolves on schedule, the upcoming
 * maintenance starts. `DEMO_SEED_LIVE=true` gives them their catalog adapter
 * instead, and real readings carry on from the seeded past.
 *
 * Refuses a database that already holds providers or samples: a demo history
 * mixed into a real one could never be told apart again.
 *
 * Written with SQL rather than through the store, like the load test and the
 * visual fixture: the store stamps its own time, and this needs ninety days of
 * exact timestamps.
 */

export const DEMO_ADAPTER_ID = "demo";
/** The settings row that says this database is a demo, and which one. */
export const DEMO_SETTING_KEY = "demoSeed";
const SEEDED_KEY = "seededFrom";
const DEFAULT_SEED = 42;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HISTORY_DAYS = 90;
/** How far past the anchor the plan runs, so the demo keeps moving after boot. */
const FUTURE_DAYS = 30;
const SAMPLE_MINUTES = 3;
/**
 * Past the last week, history is written as if polled every quarter hour: the
 * charts that far back draw days, not minutes, and it keeps a seed to a few
 * seconds instead of half a minute.
 */
const COARSE_MINUTES = 15;
/**
 * A component's bar is a day, so an hour apart is enough throughout. They were
 * most of the rows, and the public demo seeds on a tenth of a CPU, where every
 * hundred thousand rows is a visitor waiting longer (roadmap 10.12).
 */
const COMPONENT_MINUTES = 60;
const FINE_DAYS = 7;
/** The delivery log reaches this far back; older messages would only be noise. */
const LOG_DAYS = 30;

/** Picked from the catalog, in this order; an id the catalog lost is skipped. */
const DEMO_PROVIDERS = [
  "github",
  "cloudflare",
  "anthropic",
  "openai",
  "vercel",
  "slack",
  "datadog",
  "npm",
  "sentry",
  "linear",
  "twilio",
  "notion",
];

const COMPONENT_POOL = [
  "API",
  "Dashboard",
  "Webhooks",
  "Authentication",
  "CDN",
  "Search",
  "Notifications",
  "Billing",
  "Background jobs",
  "File storage",
];

const INCIDENT_NAMES = [
  (component: string) => `Elevated error rates on ${component}`,
  (component: string) => `Degraded performance for ${component}`,
  (component: string) => `Increased latency for ${component}`,
  (component: string) => `${component} unavailable for some customers`,
  (component: string) => `Delays in ${component} processing`,
];

const PHASE_BODIES: Record<string, string> = {
  investigating: "We are investigating reports of issues and will post an update as soon as we know more.",
  identified: "The issue has been identified and a fix is being implemented.",
  monitoring: "A fix has been deployed. We are monitoring the results.",
  resolved: "This incident has been resolved.",
};

const ANNOTATIONS = [
  { label: "Migrated to the new load balancer", colour: "accent" },
  { label: "Release 4.2 deployed", colour: "accent" },
  { label: "DNS provider switched", colour: "warn" },
  { label: "Office network outage", colour: "danger" },
] as const;

type Impact = "minor" | "major" | "critical";
const OVERALL_OF: Record<Impact, OverallStatus> = {
  minor: "degraded",
  major: "partial_outage",
  critical: "major_outage",
};
const RANK: Record<OverallStatus, number> = {
  operational: 0,
  unknown: 1,
  degraded: 2,
  partial_outage: 3,
  major_outage: 4,
};

interface PlannedIncident {
  id: string;
  name: string;
  impact: Impact;
  startsAt: number;
  endsAt: number;
  componentIds: string[];
  /** Lifecycle steps, in order; the last is `resolved` at `endsAt`. */
  phases: { at: number; status: string }[];
}

interface PlannedMaintenance {
  id: string;
  name: string;
  startsAt: number;
  endsAt: number;
  componentIds: string[];
}

interface PlannedProvider {
  id: string;
  name: string;
  adapter: string;
  baseUrl: string;
  components: { id: string; name: string }[];
  latencyMs: number;
  incidents: PlannedIncident[];
  maintenances: PlannedMaintenance[];
}

export interface DemoPlan {
  seed: number;
  anchor: number;
  providers: PlannedProvider[];
  annotations: { at: number; label: string; colour: string; providerId: string | null }[];
}

/** mulberry32: small, fast, and the same sequence on every platform. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (random: () => number, low: number, high: number): number => low + (high - low) * random();
const pick = <T>(random: () => number, items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

function pickImpact(random: () => number): Impact {
  const roll = random();
  return roll < 0.6 ? "minor" : roll < 0.9 ? "major" : "critical";
}

/**
 * The whole timeline, from ninety days before the anchor to thirty after —
 * pure: the same seed and anchor give the same plan, which is how the demo
 * adapter finds again after a restart what the seed wrote.
 */
export function buildDemoPlan(seed: number, anchor: number): DemoPlan {
  const random = generator(seed);
  const start = anchor - HISTORY_DAYS * DAY;
  const end = anchor + FUTURE_DAYS * DAY;

  const providers: PlannedProvider[] = [];
  for (const id of DEMO_PROVIDERS) {
    const entry = CATALOG.find((candidate) => candidate.id === id);
    if (entry === undefined) continue;
    const pool = [...COMPONENT_POOL];
    const components: { id: string; name: string }[] = [];
    const count = 3 + Math.floor(random() * 2);
    for (let index = 0; index < count; index += 1) {
      const [name] = pool.splice(Math.floor(random() * pool.length), 1) as [string];
      components.push({ id: slug(name), name });
    }

    const incidents: PlannedIncident[] = [];
    // A real page posts an incident every week or three, not every few days.
    const meanGapDays = between(random, 10, 28);
    let at = start + -Math.log(1 - random()) * meanGapDays * DAY;
    while (at < end) {
      const impact = pickImpact(random);
      const duration =
        impact === "critical"
          ? between(random, 15 * MINUTE, 2 * HOUR)
          : impact === "major"
            ? between(random, 30 * MINUTE, 5 * HOUR)
            : between(random, 20 * MINUTE, 3 * HOUR);
      const component = pick(random, components);
      const affected = [component.id];
      if (random() < 0.3) {
        const other = pick(random, components);
        if (other.id !== component.id) affected.push(other.id);
      }
      const startsAt = Math.floor(at / MINUTE) * MINUTE;
      const endsAt = startsAt + Math.floor(duration / MINUTE) * MINUTE;
      const span = endsAt - startsAt;
      incidents.push({
        id: `demo-${id}-${incidents.length + 1}`,
        name: pick(random, INCIDENT_NAMES)(component.name),
        impact,
        startsAt,
        endsAt,
        componentIds: affected,
        phases: [
          { at: startsAt, status: "investigating" },
          { at: startsAt + Math.floor((span * between(random, 0.15, 0.35)) / MINUTE) * MINUTE, status: "identified" },
          { at: startsAt + Math.floor((span * between(random, 0.55, 0.8)) / MINUTE) * MINUTE, status: "monitoring" },
          { at: endsAt, status: "resolved" },
        ],
      });
      // Never before this one has ended: `writeDemoPlan` relies on it.
      at = endsAt + MINUTE + -Math.log(1 - random()) * meanGapDays * DAY;
    }

    const maintenances: PlannedMaintenance[] = [];
    let window = start + between(random, 5, 25) * DAY;
    while (window < end) {
      // At night, UTC, on the hour, like every real maintenance notice.
      const startsAt = Math.floor(window / DAY) * DAY + 2 * HOUR;
      const component = pick(random, components);
      maintenances.push({
        id: `demo-${id}-m${maintenances.length + 1}`,
        name: `Scheduled maintenance on ${component.name}`,
        startsAt,
        endsAt: startsAt + (1 + Math.floor(random() * 3)) * HOUR,
        componentIds: [component.id],
      });
      window += between(random, 20, 40) * DAY;
    }

    providers.push({
      id: entry.id,
      name: entry.name,
      adapter: entry.adapter,
      baseUrl: entry.baseUrl,
      components,
      latencyMs: Math.round(between(random, 80, 420)),
      incidents,
      maintenances,
    });
  }

  // A demo whose every tile is green shows half the dashboard. If chance left
  // nothing open at the anchor, the third provider gets an incident that
  // started three-quarters of an hour ago and resolves after the visit.
  const openAtAnchor = providers.some((provider) =>
    provider.incidents.some((incident) => incident.startsAt <= anchor && anchor < incident.endsAt),
  );
  const target = providers[2];
  if (!openAtAnchor && target !== undefined) {
    const startsAt = anchor - 45 * MINUTE;
    const component = target.components[0] as { id: string; name: string };
    const incident: PlannedIncident = {
      id: `demo-${target.id}-now`,
      name: `Elevated error rates on ${component.name}`,
      impact: "major",
      startsAt,
      endsAt: anchor + 2 * HOUR,
      componentIds: [component.id],
      phases: [
        { at: startsAt, status: "investigating" },
        { at: startsAt + 25 * MINUTE, status: "identified" },
        { at: anchor + HOUR, status: "monitoring" },
        { at: anchor + 2 * HOUR, status: "resolved" },
      ],
    };
    // Anything of its own overlapping the window gives way to it.
    target.incidents = [
      ...target.incidents.filter((other) => other.endsAt <= startsAt || other.startsAt >= incident.endsAt),
      incident,
    ].sort((a, b) => a.startsAt - b.startsAt);
  }

  // Two to three weeks apart, so no two labels share a stretch of the chart.
  let marker = start;
  const annotations = ANNOTATIONS.map((annotation, index) => {
    marker += between(random, 14, 20) * DAY;
    return {
      at: Math.floor(marker / HOUR) * HOUR,
      label: annotation.label,
      colour: annotation.colour,
      providerId: index === 2 ? (providers[1]?.id ?? null) : null,
    };
  });

  return { seed, anchor, providers, annotations };
}

/** What the provider's page would have said at `at`. */
export function readingAt(provider: PlannedProvider, at: number): NormalizedStatus {
  const active = provider.incidents.filter((incident) => incident.startsAt <= at && at < incident.endsAt);
  const componentStatus = new Map<string, OverallStatus>();
  let overall: OverallStatus = "operational";
  for (const incident of active) {
    const status = OVERALL_OF[incident.impact];
    if (RANK[status] > RANK[overall]) overall = status;
    for (const id of incident.componentIds) {
      const current = componentStatus.get(id) ?? "operational";
      if (RANK[status] > RANK[current]) componentStatus.set(id, status);
    }
  }
  return {
    provider: provider.id,
    overallStatus: overall,
    activeIncidents: active.map((incident) => {
      const reached = incident.phases.filter((phase) => phase.at <= at);
      const last = reached[reached.length - 1] ?? incident.phases[0];
      return {
        id: incident.id,
        name: incident.name,
        impact: incident.impact,
        status: last?.status ?? "investigating",
        updatedAt: new Date(last?.at ?? incident.startsAt).toISOString(),
        createdAt: new Date(incident.startsAt).toISOString(),
      };
    }),
    components: provider.components.map((component) => ({
      ...component,
      status: componentStatus.get(component.id) ?? "operational",
    })),
    // Running now, or announced: a week ahead, as a status page lists them.
    maintenances: provider.maintenances
      .filter((window) => window.endsAt > at && window.startsAt < at + 7 * DAY)
      .map((window) => ({
        id: window.id,
        name: window.name,
        status: window.startsAt <= at ? "in_progress" : "scheduled",
        startsAt: new Date(window.startsAt).toISOString(),
        endsAt: new Date(window.endsAt).toISOString(),
        componentIds: window.componentIds,
      })),
    fetchedAt: new Date(at).toISOString(),
  };
}

/** The plan the running instance reads — one per process, like the self monitor's. */
let current: DemoPlan | null = null;

const demoAdapter: Adapter = {
  id: DEMO_ADAPTER_ID,
  kind: "page",
  async fetchStatus(service: ServiceRef): Promise<NormalizedStatus> {
    const provider = current?.providers.find((candidate) => candidate.id === service.id);
    if (provider === undefined) {
      throw new Error(`${service.id} is not part of the demo seed — give it a real adapter`);
    }
    return readingAt(provider, Date.now());
  },
  async fetchIncidentUpdates(service: ServiceRef, incidentId: string): Promise<IncidentUpdate[]> {
    const incident = current?.providers
      .find((candidate) => candidate.id === service.id)
      ?.incidents.find((candidate) => candidate.id === incidentId);
    if (incident === undefined) return [];
    const now = Date.now();
    // Newest first, as a status page lists them.
    return incident.phases
      .filter((phase) => phase.at <= now)
      .map((phase) => ({
        at: new Date(phase.at).toISOString(),
        status: phase.status,
        body: PHASE_BODIES[phase.status] ?? "",
      }))
      .reverse();
  },
};

function activate(plan: DemoPlan): void {
  current = plan;
  try {
    getAdapter(DEMO_ADAPTER_ID);
  } catch {
    registerAdapter(demoAdapter);
  }
}

const demoSettingSchema = (raw: string): { seed: number; anchor: number } => {
  const parsed = JSON.parse(raw) as { seed?: unknown; anchor?: unknown };
  if (typeof parsed.seed !== "number" || typeof parsed.anchor !== "number") {
    throw new Error(`the ${DEMO_SETTING_KEY} setting is not { seed, anchor }: ${raw}`);
  }
  return { seed: parsed.seed, anchor: parsed.anchor };
};

/** Whether this boot asks for a demo — the starter providers then stay out of its way. */
export const demoRequested = (env: NodeJS.ProcessEnv): boolean => env["DEMO_SEED"] === "true" || demoMode(env);

function readSeedValue(env: NodeJS.ProcessEnv): number {
  const raw = env["DEMO_SEED_VALUE"] ?? "";
  if (raw === "") return DEFAULT_SEED;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`DEMO_SEED_VALUE must be a whole number of 0 or more, not "${raw}"`);
  }
  return value;
}

/**
 * Boot hook. Seeds an empty database once when `DEMO_SEED=true`, and on every
 * boot of a database that was seeded so puts the demo adapter back in place —
 * whether or not the variable is still set, since the providers name it.
 */
export function useDemoSeed(db: DatabaseSync, env: NodeJS.ProcessEnv, logger: Logger, now: number = Date.now()): void {
  const stored = db.prepare("SELECT value FROM settings WHERE key = ?").get(DEMO_SETTING_KEY) as
    | { value: string }
    | undefined;
  if (stored !== undefined) {
    const { seed, anchor } = demoSettingSchema(stored.value);
    activate(buildDemoPlan(seed, anchor));
    if (demoRequested(env)) logger.info("DEMO_SEED: the database already holds its demo history, not seeding again", { seed });
    return;
  }
  if (!demoRequested(env)) return;
  if (demoMode(env) && env["DEMO_SEED_LIVE"] === "true") {
    throw new Error("DEMO_MODE is set together with DEMO_SEED_LIVE: set one — the public demo makes no outgoing request");
  }

  if ((env["SEED_CONFIG"] ?? "") !== "" || (env["SEED_PROVIDERS"] ?? "") !== "") {
    throw new Error("DEMO_SEED is set together with SEED_CONFIG or SEED_PROVIDERS: set one — the demo brings its own providers");
  }
  const [counts] = db
    .prepare("SELECT (SELECT COUNT(*) FROM services) AS services, (SELECT COUNT(*) FROM status_samples) AS samples")
    .all() as { services: number; samples: number }[];
  if ((counts?.services ?? 0) > 0 || (counts?.samples ?? 0) > 0) {
    throw new Error(
      `DEMO_SEED=true needs an empty database, and this one already holds ${counts?.services ?? 0} provider(s) and ` +
        `${counts?.samples ?? 0} sample(s) — point DB_PATH at a new file, or unset DEMO_SEED`,
    );
  }

  const seed = readSeedValue(env);
  const anchor = Math.floor(now / (SAMPLE_MINUTES * MINUTE)) * SAMPLE_MINUTES * MINUTE;
  const plan = buildDemoPlan(seed, anchor);
  const live = env["DEMO_SEED_LIVE"] === "true";
  const started = Date.now();
  savepoint(db, "demo_seed", () => {
    writeDemoPlan(db, plan, { live });
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(SEEDED_KEY, "DEMO_SEED");
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(DEMO_SETTING_KEY, JSON.stringify({ seed, anchor }));
  });
  activate(plan);
  logger.info("DEMO_SEED: wrote 90 days of demo history", {
    seed,
    providers: plan.providers.length,
    live,
    ms: Date.now() - started,
  });
}

/** Writes the plan's past — everything up to the anchor — into a migrated, empty database. */
export function writeDemoPlan(db: DatabaseSync, plan: DemoPlan, options: { live: boolean }): void {
  const iso = (at: number): string => new Date(at).toISOString();
  const start = plan.anchor - HISTORY_DAYS * DAY;
  // Its own stream: the plan's generator must not move when a sample is added.
  const noise = generator(plan.seed ^ 0x5eed);

  // Every provider is polled at the same instants; their ISO text is worked out once.
  interface Tick {
    at: number;
    iso: string;
    components: boolean;
  }
  const ticks: Tick[] = [];
  const fineFrom = plan.anchor - FINE_DAYS * DAY;
  for (let at = start; at <= plan.anchor; ) {
    ticks.push({ at, iso: iso(at), components: (at - start) % (COMPONENT_MINUTES * MINUTE) === 0 });
    at += (at < fineFrom ? COARSE_MINUTES : SAMPLE_MINUTES) * MINUTE;
  }

  // A provider's rows go in as one JSON array per statement: half a million
  // separate `run()` calls cost three times as long as the inserts themselves.
  const insertSamples = db.prepare(
    `INSERT INTO status_samples (provider_id, observed_at, overall_status, ok, latency_ms)
     SELECT ?, value->>0, value->>1, value->>2, value->>3 FROM json_each(?)`,
  );
  const insertComponentSamples = db.prepare(
    `INSERT INTO component_samples (provider_id, component_id, observed_at, status, ok)
     SELECT ?, value->>0, value->>1, value->>2, value->>3 FROM json_each(?)`,
  );
  const insertState = db.prepare(
    "INSERT INTO provider_state (provider_id, overall_status, active_incidents, components, maintenances, fetched_at, failure_count, degraded_notified) VALUES (?, ?, ?, ?, ?, ?, 0, 0)",
  );
  const insertIncident = db.prepare(
    "INSERT INTO incidents (provider_id, incident_id, name, impact, status, started_at, updated_at, resolved_at, declared_at, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insertMaintenance = db.prepare(
    "INSERT INTO maintenances (provider_id, maintenance_id, name, status, starts_at, ends_at, component_ids, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const insertNotification = db.prepare(
    "INSERT INTO notifications (provider_id, channel, kind, text, sent_at, ok, error, attempts) VALUES (?, 'webhook', ?, ?, ?, ?, ?, ?)",
  );
  // Every seventh message failed after its retries, so the log's failed
  // filter has something to show as well.
  let sent = 0;
  const notify = (providerId: string, kind: string, text: string, at: number): void => {
    sent += 1;
    const failed = sent % 7 === 0;
    insertNotification.run(providerId, kind, text, iso(at), failed ? 0 : 1, failed ? "HTTP 502" : null, failed ? 3 : 1);
  };

  for (const provider of plan.providers) {
    insertService(
      db,
      serviceDefinitionSchema.parse({
        id: provider.id,
        name: provider.name,
        adapter: options.live ? provider.adapter : DEMO_ADAPTER_ID,
        baseUrl: provider.baseUrl,
        components: provider.components,
      }),
    );
    db.prepare("UPDATE services SET created_at = ? WHERE id = ?").run(iso(start), provider.id);

    // A provider's incidents never overlap (each starts after the last ended),
    // so one cursor walking forward finds the open one — `readingAt` on every
    // one of ~43,000 ticks is what made a seed take half a minute.
    let cursor = 0;
    const samples: [string, OverallStatus, number, number][] = [];
    const componentSamples: [string, string, OverallStatus, number][] = [];
    for (const { at, iso: observedAt, components } of ticks) {
      while (cursor < provider.incidents.length && (provider.incidents[cursor] as PlannedIncident).endsAt <= at) cursor += 1;
      const incident = provider.incidents[cursor];
      const status: OverallStatus =
        incident !== undefined && incident.startsAt <= at ? OVERALL_OF[incident.impact] : "operational";
      const ok = status === "operational";
      // Slower in trouble, as a page under load is.
      const latency = Math.round(provider.latencyMs * between(noise, 0.8, 1.25) * (ok ? 1 : between(noise, 1.5, 3)));
      samples.push([observedAt, status, ok ? 1 : 0, latency]);
      if (components) {
        for (const component of readingAt(provider, at).components) {
          componentSamples.push([component.id, observedAt, component.status, component.status === "operational" ? 1 : 0]);
        }
      }
    }
    insertSamples.run(provider.id, JSON.stringify(samples));
    insertComponentSamples.run(provider.id, JSON.stringify(componentSamples));

    const now = readingAt(provider, plan.anchor);
    insertState.run(
      provider.id,
      now.overallStatus,
      JSON.stringify(now.activeIncidents),
      JSON.stringify(now.components),
      JSON.stringify(now.maintenances),
      iso(plan.anchor),
    );

    for (const incident of provider.incidents) {
      if (incident.startsAt > plan.anchor) continue;
      const open = incident.endsAt > plan.anchor;
      const reached = incident.phases.filter((phase) => phase.at <= plan.anchor);
      const last = reached[reached.length - 1] ?? incident.phases[0];
      insertIncident.run(
        provider.id,
        incident.id,
        incident.name,
        incident.impact,
        last?.status ?? "investigating",
        iso(incident.startsAt),
        iso(last?.at ?? incident.startsAt),
        open ? null : iso(incident.endsAt),
        iso(incident.startsAt),
        iso(incident.startsAt),
      );
      if (incident.startsAt >= plan.anchor - LOG_DAYS * DAY) {
        notify(provider.id, "incident_opened", `🔴 ${provider.name} — ${incident.name}`, incident.startsAt);
        if (!open) notify(provider.id, "incident_resolved", `🟢 ${provider.name} — ${incident.name}`, incident.endsAt);
      }
    }

    for (const window of provider.maintenances) {
      // Past windows, and the ones already announced at the anchor.
      if (window.startsAt > plan.anchor + 7 * DAY) continue;
      const status = window.endsAt <= plan.anchor ? "completed" : window.startsAt <= plan.anchor ? "in_progress" : "scheduled";
      insertMaintenance.run(
        provider.id,
        window.id,
        window.name,
        status,
        iso(window.startsAt),
        iso(window.endsAt),
        JSON.stringify(window.componentIds),
        iso(Math.max(start, window.startsAt - 7 * DAY)),
        iso(Math.min(plan.anchor, window.endsAt)),
      );
    }
  }

  // One cycle a poll: the charts tell "nobody was watching" from "nothing
  // happened" by these, and the demo was watching the whole time.
  db.prepare(
    `INSERT INTO poll_cycles (started_at, finished_at, interval_minutes, providers)
     SELECT value->>0, value->>1, value->>2, ? FROM json_each(?)`,
  ).run(
    plan.providers.length,
    JSON.stringify(ticks.map((tick, index) => [tick.iso, iso(tick.at + 2_000), index === 0 ? COARSE_MINUTES : (tick.at - (ticks[index - 1] as Tick).at) / MINUTE])),
  );

  const insertAnnotation = db.prepare(
    "INSERT INTO annotations (at, label, colour, provider_id, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  for (const annotation of plan.annotations) {
    insertAnnotation.run(iso(annotation.at), annotation.label, annotation.colour, annotation.providerId, iso(annotation.at));
  }

  // A demo opens on the dashboard, not on the first-run wizard and its tour.
  for (const key of ["wizardDone", "tourSeen"]) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, 'true')").run(key);
  }
  db.prepare("UPDATE settings SET value = ? WHERE key = 'pollIntervalMinutes'").run(String(SAMPLE_MINUTES));
}
