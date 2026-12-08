import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { ROUTE_PATHS } from "../../../routePaths.ts";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.tsx";
import { Label } from "@/components/ui/label.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useFireDrill, useFireDrillActions } from "@/hooks/queries.ts";
import { useBusyControls } from "@/hooks/useBusy.tsx";
import { formatDateTime, formatTime } from "@/lib/format.ts";
import type { FireDrillState, ServiceDefinition } from "@/lib/types.ts";

/** The lengths offered; the server takes 1 to 120. */
const MINUTES = [5, 15, 30, 60] as const;

/**
 * The fire drill — roadmap 15.10. A pretend outage of one provider sent down
 * the real path, so the operator learns whether the person who has to be woken
 * is woken. Beside the routing rules and the message preview because it answers
 * the same question they do — what happens when something breaks — by doing it.
 *
 * It sends real messages to real people, so the button only opens a
 * confirmation; nothing goes out until that is answered.
 */
export function FireDrillRow({ services }: { services: ServiceDefinition[] }) {
  const { t, i18n } = useTranslation();
  const query = useFireDrill();
  const { start, end } = useFireDrillActions();
  const { setDialogOpen } = useBusyControls();
  const enabled = services.filter((service) => service.enabled);
  const [providerId, setProviderId] = useState<string>("");
  const [minutes, setMinutes] = useState<number>(15);
  const [confirming, setConfirming] = useState(false);
  const chosen = enabled.find((service) => service.id === providerId) ?? enabled[0];
  const nameOf = (id: string) => services.find((service) => service.id === id)?.name ?? id;

  // Same claim-it-release-it as every other settings dialog: an unmount runs
  // no `onOpenChange`, and a stranded claim holds the dashboard's poll.
  useEffect(() => () => setDialogOpen(false), [setDialogOpen]);
  const openConfirm = (next: boolean) => {
    setConfirming(next);
    setDialogOpen(next);
    if (!next) start.reset();
  };

  if (query.isPending) return <Skeleton className="h-9 w-40" />;
  if (query.isError) {
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
        {t("drill.load-failed")}
        <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
          {t("action.retry")}
        </Button>
      </div>
    );
  }

  const state = query.data;
  const running = state.drill !== null && state.drill.endedAt === null ? state.drill : null;

  if (running !== null) {
    return (
      <div className="flex w-full flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <Badge variant="outline" className="self-start border-[var(--status-accent-border)] bg-[var(--status-accent-tint)]">
              {t("drill.running")}
            </Badge>
            <span className="text-sm text-muted-foreground">
              {t("drill.running-detail", {
                provider: nameOf(running.providerId),
                started: formatTime(i18n.language, running.startedAt),
                ends: formatTime(i18n.language, running.endsAt),
              })}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={end.isPending}
            onClick={() => end.mutate(running.id)}
          >
            {t("drill.end")}
          </Button>
        </div>
        <Reached state={state} />
      </div>
    );
  }

  if (chosen === undefined) {
    return <p className="text-sm text-muted-foreground">{t("drill.no-providers")}</p>;
  }

  const startError = start.error;
  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="drill-provider">{t("drill.provider")}</Label>
          <Select value={chosen.id} onValueChange={setProviderId}>
            <SelectTrigger id="drill-provider" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {enabled.map((service) => (
                <SelectItem key={service.id} value={service.id}>
                  {service.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="drill-minutes">{t("drill.length")}</Label>
          <Select value={String(minutes)} onValueChange={(value) => setMinutes(Number(value))}>
            <SelectTrigger id="drill-minutes" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MINUTES.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {t("drill.minutes", { count: value })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Dialog open={confirming} onOpenChange={openConfirm}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm">
              {t("drill.start")}
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("drill.confirm.title", { provider: chosen.name })}</DialogTitle>
              <DialogDescription>
                {t("drill.confirm.lead", { provider: chosen.name, count: minutes })}
              </DialogDescription>
            </DialogHeader>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>{t("drill.confirm.channels")}</li>
              <li>{t("drill.confirm.escalation")}</li>
              <li>{t("drill.confirm.quiet-hours")}</li>
            </ul>
            <p className="text-xs text-muted-foreground">{t("drill.confirm.marker")}</p>
            {startError !== null && (
              <p role="alert" className="text-sm text-destructive">
                {t("drill.start-failed", {
                  error: startError instanceof Error ? startError.message : String(startError),
                })}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => openConfirm(false)}>
                {t("action.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={start.isPending}
                onClick={() =>
                  start.mutate({ providerId: chosen.id, minutes }, { onSuccess: () => openConfirm(false) })
                }
              >
                {t("drill.confirm.send")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      {state.drill !== null && state.drill.endedAt !== null && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm text-muted-foreground">
            {t("drill.last", {
              provider: nameOf(state.drill.providerId),
              at: formatDateTime(i18n.language, state.drill.startedAt),
            })}
          </span>
          <Reached state={state} />
        </div>
      )}
    </div>
  );
}

/** Who the drill reached, per channel, off the delivery log. */
function Reached({ state }: { state: FireDrillState }) {
  const { t } = useTranslation();
  if (state.reached.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("drill.reached-none")}</p>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="flex flex-col divide-y divide-border text-sm" aria-label={t("drill.reached")}>
        {state.reached.map((row) => (
          <li key={row.channel} className="flex items-center justify-between gap-6 py-2">
            <span className="font-mono text-xs">{row.channel}</span>
            <span className="flex gap-3 font-mono text-xs">
              <span>{t("drill.sent", { count: row.sent })}</span>
              {row.failed > 0 && (
                <span className="text-destructive">{t("drill.failed", { count: row.failed })}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {t("drill.reached-hint")}{" "}
        <Link className="underline underline-offset-4" to={ROUTE_PATHS.deliveryLog}>
          {t("drill.open-log")}
        </Link>
      </p>
    </div>
  );
}
