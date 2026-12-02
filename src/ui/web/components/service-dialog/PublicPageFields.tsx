import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group.tsx";
import type { PublicDetail, PublicPageSetting } from "@/lib/types.ts";

/**
 * Roadmap 9.12: what the public status page shows of one provider, edited in
 * the service dialog (prototype: design/claude-design-prototypes/public-page-privacy).
 * The server enforces all of it in `src/ui/publicPage.ts`; this only says it.
 */

/** The form's copy of the setting: every field filled, defaults included. */
export interface PublicPageDraft {
  visible: boolean;
  alias: string;
  detail: PublicDetail;
}

const DETAILS: readonly PublicDetail[] = ["status", "incidents", "full"];

/** Whole keys, never built from the value: the catalog test finds them by name. */
const DETAIL_KEYS: Record<PublicDetail, { label: string; hint: string; preview: string }> = {
  status: {
    label: "field.public-detail-status",
    hint: "field.public-detail-status-hint",
    preview: "field.public-preview-status",
  },
  incidents: {
    label: "field.public-detail-incidents",
    hint: "field.public-detail-incidents-hint",
    preview: "field.public-preview-incidents",
  },
  full: {
    label: "field.public-detail-full",
    hint: "field.public-detail-full-hint",
    preview: "field.public-preview-full",
  },
};

/** Mirrors the alias bound in `publicPageSchema`. */
const ALIAS_MAX = 80;

export function draftOf(setting: PublicPageSetting | null | undefined): PublicPageDraft {
  return {
    visible: setting?.visible ?? true,
    alias: setting?.alias ?? "",
    detail: setting?.detail ?? "full",
  };
}

/**
 * What a draft saves as: only the fields that differ from the default, and
 * null when none does, so an untouched provider stores nothing. An alias saves
 * as status only, because that is what the page will show (see the note).
 */
export function settingOf(draft: PublicPageDraft): PublicPageSetting | null {
  const alias = draft.alias.trim();
  const detail = alias === "" ? draft.detail : "status";
  const setting: PublicPageSetting = {
    ...(draft.visible ? {} : { visible: false }),
    ...(alias === "" ? {} : { alias }),
    ...(detail === "full" ? {} : { detail }),
  };
  return Object.keys(setting).length === 0 ? null : setting;
}

export function PublicPageFields({
  draft,
  onChange,
  enabled,
  realName,
  fieldProps,
}: {
  draft: PublicPageDraft;
  onChange: (next: PublicPageDraft) => void;
  /** False when `PUBLIC_PAGE` is off; undefined when an older server did not say. */
  enabled: boolean | undefined;
  realName: string;
  /** `useFieldProps()`: marks the dashboard busy while a field is focused. */
  fieldProps: { onFocus: () => void; onBlur: () => void };
}) {
  const { t } = useTranslation();

  if (enabled === false) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("field.public-page-off", { variable: "PUBLIC_PAGE" })}
      </p>
    );
  }

  const aliased = draft.alias.trim() !== "";
  const shown = aliased ? "status" : draft.detail;
  const name = aliased ? draft.alias.trim() : realName;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="service-public-visible">{t("field.public-visible")}</Label>
          <span id="service-public-visible-hint" className="text-xs text-muted-foreground">
            {t("field.public-visible-hint")}
          </span>
        </div>
        <Switch
          id="service-public-visible"
          checked={draft.visible}
          onCheckedChange={(visible) => onChange({ ...draft, visible })}
          aria-describedby="service-public-visible-hint"
        />
      </div>

      {draft.visible && (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="service-public-alias">{t("field.public-alias")}</Label>
            <Input
              id="service-public-alias"
              value={draft.alias}
              maxLength={ALIAS_MAX}
              placeholder={realName}
              onChange={(event) => onChange({ ...draft, alias: event.target.value })}
              aria-describedby="service-public-alias-hint"
              {...fieldProps}
            />
            <span id="service-public-alias-hint" className="text-xs text-muted-foreground">
              {t("field.public-alias-hint")}
            </span>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="pb-1.5 text-sm font-medium">{t("field.public-detail")}</legend>
            <ToggleGroup
              type="single"
              value={shown}
              onValueChange={(value) => value !== "" && onChange({ ...draft, detail: value as PublicDetail })}
              disabled={aliased}
              aria-describedby={aliased ? "service-public-alias-forces" : undefined}
              className="flex w-full flex-col items-stretch gap-2"
            >
              {DETAILS.map((detail) => (
                <ToggleGroupItem
                  key={detail}
                  value={detail}
                  className="h-auto flex-col items-start gap-1 rounded-md border border-border px-3.5 py-3 text-left data-[state=on]:border-primary"
                >
                  <span className="text-sm">{t(DETAIL_KEYS[detail].label)}</span>
                  <span className="text-xs font-normal whitespace-normal text-muted-foreground">
                    {t(DETAIL_KEYS[detail].hint)}
                  </span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {aliased && (
              <p id="service-public-alias-forces" className="text-xs text-muted-foreground">
                {t("field.public-alias-forces-status")}
              </p>
            )}
          </fieldset>
        </>
      )}

      <div className="flex flex-col gap-1 rounded-md bg-muted px-3 py-2.5" aria-live="polite">
        <span className="text-xs text-muted-foreground">{t("field.public-preview")}</span>
        <span className="text-sm">
          {draft.visible
            ? t(DETAIL_KEYS[shown].preview, { name })
            : t("field.public-preview-hidden")}
        </span>
      </div>
    </div>
  );
}
