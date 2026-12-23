import { createContext, use } from "react";
import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { useSettingsToastReport } from "@/components/settings/SettingsToasts.tsx";
import { useReconcileConfig } from "@/hooks/queries.ts";
import { formatRelative } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import type { ManagedConfig } from "@/lib/types.ts";

/**
 * Roadmap 7.14: what a followed `config.yml` manages, for the rows to ask about
 * themselves. Null when no file is followed, which is also what a section
 * rendered on its own reads.
 */
const ManagedContext = createContext<ManagedConfig | null>(null);
export const ManagedProvider = ManagedContext.Provider;
export const useManaged = (): ManagedConfig | null => use(ManagedContext);

/** The mark every managed row carries: a control that is off has to say why. */
export function FromFile() {
  const { t } = useTranslation();
  const managed = useManaged();
  return (
    <span
      data-slot="from-file"
      title={managed?.source}
      className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground"
    >
      <Lock aria-hidden="true" className="size-3.5" />
      <span className="max-sm:sr-only">{t("managed.mark")}</span>
    </span>
  );
}

/** The strip above Settings while a file is followed; without one there is nothing to say. */
export function ManagedBanner() {
  const { t, i18n } = useTranslation();
  const managed = useManaged();
  const reconcile = useReconcileConfig();
  const toast = useSettingsToastReport();
  if (managed === null) return null;
  const failed = managed.error !== null;
  const applied = formatRelative(i18n.language, managed.appliedAt);

  const readAgain = (): void => {
    toast("data", undefined);
    reconcile.mutate(undefined, {
      onSuccess: ({ changes }) =>
        toast("data", { text: changes === 0 ? t("managed.unchanged") : t("managed.applied", { count: changes }), tone: "ok" }),
      onError: (error) => toast("data", { text: error instanceof Error ? error.message : String(error), tone: "error" }),
    });
  };

  return (
    <section
      aria-label={t("managed.label")}
      className={cn(
        "flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card px-5 py-4",
        failed ? "border-destructive" : "border-border",
      )}
    >
      <div role={failed ? "alert" : undefined} className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <span className="text-sm">{t(failed ? "managed.failed" : "managed.title")}</span>
        <span className="font-mono text-xs break-all text-muted-foreground">{managed.source}</span>
        {failed && <span className="font-mono text-xs break-words text-destructive">{managed.error}</span>}
        <span className="text-xs text-muted-foreground">
          {t(failed ? "managed.failed.hint" : "managed.hint", { when: applied })}
        </span>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={reconcile.isPending} onClick={readAgain}>
        {t(reconcile.isPending ? "managed.reading" : "managed.read-again")}
      </Button>
    </section>
  );
}
