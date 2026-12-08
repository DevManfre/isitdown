import { Siren } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import { useConfigChrome, useFireDrill, useFireDrillActions } from "@/hooks/queries.ts";
import { formatTime } from "@/lib/format.ts";

/**
 * Said on every view while a fire drill is sending (roadmap 15.10): the pages
 * arriving on somebody's phone are pretend, and whoever looks at the dashboard
 * because of them should read that before anything else. Nothing renders
 * otherwise.
 */
export function FireDrillBanner() {
  const { t, i18n } = useTranslation();
  const drill = useFireDrill().data?.drill ?? null;
  const services = useConfigChrome().data?.services ?? [];
  const { end } = useFireDrillActions();
  if (drill === null || drill.endedAt !== null) return null;
  const provider = services.find((service) => service.id === drill.providerId)?.name ?? drill.providerId;
  return (
    <div
      role="status"
      data-slot="fire-drill-banner"
      className="flex items-center justify-between gap-3 border-b border-[var(--status-accent-border)] bg-[var(--status-accent-tint)] px-4 py-2 text-xs"
    >
      <span className="flex items-center gap-2">
        <Siren aria-hidden="true" className="size-3.5 shrink-0" />
        {t("drill.banner", { provider, ends: formatTime(i18n.language, drill.endsAt) })}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={end.isPending}
        onClick={() => end.mutate(drill.id)}
      >
        {t("drill.end")}
      </Button>
    </div>
  );
}
