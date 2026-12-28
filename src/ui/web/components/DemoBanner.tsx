import { Eye } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useStatusChrome } from "@/hooks/queries.ts";

/**
 * Said on every view of the public demo (roadmap 10.12): the outages on screen
 * are made up, and a save that is refused is refused on purpose. Nothing
 * renders on anybody's own instance.
 */
export function DemoBanner() {
  const { t } = useTranslation();
  if (useStatusChrome().data?.demo !== true) return null;
  return (
    <div
      role="status"
      data-slot="demo-banner"
      className="flex items-center gap-2 border-b border-[var(--status-accent-border)] bg-[var(--status-accent-tint)] px-4 py-2 text-xs"
    >
      <Eye aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{t("demo.banner")}</span>
    </div>
  );
}
