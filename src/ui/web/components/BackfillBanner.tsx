import { useEffect, useRef } from "react";
import { History } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { useStatusChrome } from "@/hooks/queries.ts";

/**
 * Says so while the server is rebuilding the 90-day history from the
 * providers' incident feeds (roadmap 8.10). The rebuild runs after the server
 * starts answering, so for its first minute a fresh instance can show bars
 * that are still filling in — read as history, they would claim days of
 * nothing having happened. Nothing renders otherwise, and when the rebuild
 * finishes every query is read again, so the bars fill in without a reload.
 */
export function BackfillBanner() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const backfilling = useStatusChrome().data?.backfilling === true;
  const was = useRef(backfilling);

  useEffect(() => {
    if (was.current && !backfilling) void client.invalidateQueries();
    was.current = backfilling;
  }, [backfilling, client]);

  if (!backfilling) return null;
  return (
    <div
      role="status"
      data-slot="backfill-banner"
      className="flex items-center gap-2 border-b border-[var(--status-accent-border)] bg-[var(--status-accent-tint)] px-4 py-2 text-xs"
    >
      <History aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{t("backfill.running")}</span>
    </div>
  );
}
