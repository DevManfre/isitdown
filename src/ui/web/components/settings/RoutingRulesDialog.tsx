import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.tsx";
import { PasteJsonDialog } from "@/components/PasteJsonDialog.tsx";
import { CHANNEL_NAME_KEYS } from "@/components/settings/ChannelRow.tsx";
import { RoutingRules } from "@/components/RoutingRules.tsx";
import { useRoutingMutations } from "@/hooks/queries.ts";
import { useBusyControls } from "@/hooks/useBusy.tsx";
import { copyText } from "@/lib/clipboard.ts";
import { formatList } from "@/lib/format.ts";
import { idleParts, readRules, rulesToJson, type SharedRules } from "@/lib/routingShare.ts";
import type { DescribedChannel, QuietHoursPolicy, RoutingResponse, RoutingRule } from "@/lib/types.ts";
import { cn } from "@/lib/utils.ts";
import { EVENT_CLASSES, GROUP_PREFIX, TAG_PREFIX } from "../../../../core/routing.ts";

/**
 * The rules editor, behind a button.
 *
 * It is the one setting that does not belong in the settings column: its table
 * is `min-w-max` inside an `overflow-x-auto` box, i.e. it already admits that
 * it wants more width than a row can give it. In the section it is a row that
 * says how many rules there are; the editing happens here, with the Save
 * button `RoutingRules` already owns — a rules list mid-edit is not a state to
 * persist on keystroke.
 *
 * Poll handling is `ServiceDialog`'s, for `ServiceDialog`'s reasons: one
 * `close()` on every path (Radix's own setter fires `onOpenChange`, a
 * programmatic close does not), plus an unmount cleanup, because navigating
 * away via the Rail with this open would otherwise strand `dialogOpen` at
 * `true` for the rest of the session.
 */
export function RoutingRulesDialog({
  routing,
  channels,
  services,
  quietHours,
  readOnly = false,
}: {
  routing: RoutingResponse;
  channels: DescribedChannel[];
  services: { id: string; name: string; group?: string | null; tags?: string[] | null; components?: { id: string; name: string }[] }[];
  /** The window the dry run evaluates with — see `DryRun` in RoutingRules. */
  quietHours?: QuietHoursPolicy | undefined;
  /** The followed `config.yml` holds the rules (roadmap 7.14). */
  readOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { setDialogOpen } = useBusyControls();
  const [open, setOpen] = useState(false);
  const save = useRoutingMutations().save;
  // Roadmap 14.11. `before` is what a paste replaced, kept until the next edit:
  // an Undo offered after one would take that edit with it.
  const [pasting, setPasting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean; before?: RoutingRule[] } | undefined>(undefined);
  const channelName = (id: string): string => (id === "*" ? t("routing.channels.all") : t(CHANNEL_NAME_KEYS[id] ?? id, { defaultValue: id }));
  const targetName = (target: string): string => {
    if (target === "*") return t("routing.provider.any");
    if (target.startsWith(GROUP_PREFIX)) return t("routing.provider.group", { group: target.slice(GROUP_PREFIX.length) });
    if (target.startsWith(TAG_PREFIX)) return t("routing.provider.tag", { tag: target.slice(TAG_PREFIX.length) });
    return services.find((service) => service.id === target)?.name ?? target;
  };

  const copy = async (): Promise<void> => {
    const copied = await copyText(rulesToJson(t("settings.routing"), routing.rules));
    setNotice(copied ? { text: t("routing.copied") } : { text: t("paste.no-clipboard"), failed: true });
  };
  const replace = async ({ rules }: SharedRules): Promise<void> => {
    const before = routing.rules;
    await save.mutateAsync(rules);
    setPasting(false);
    setNotice({ text: t("routing.paste.done", { count: rules.length }), before });
  };
  const undo = (before: RoutingRule[]): void =>
    save.mutate(before, {
      onSuccess: () => setNotice({ text: t("routing.paste.undone") }),
      onError: (error) => setNotice({ text: error instanceof Error ? error.message : String(error), failed: true }),
    });

  const preview = ({ name, rules }: SharedRules) => {
    const idle = idleParts(rules, channels, services);
    return (
      <>
        <div className="flex flex-col gap-2 rounded-md border border-border px-3.5 py-3 text-sm">
          <span>{t("routing.paste.preview", { name, count: rules.length, current: routing.rules.length })}</span>
          <ol className="flex flex-col gap-1.5 text-xs">
            {rules.map((rule, index) => (
              <li key={index} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-2">
                <span className="font-mono text-muted-foreground">{index + 1}</span>
                <span>
                  {[
                    targetName(rule.provider),
                    ...(rule.classes.length === EVENT_CLASSES.length ? [] : rule.classes.map((name) => t(`routing.class.${name}`))),
                    ...(rule.minSeverity === "any" ? [] : [t("routing.paste.from", { severity: t(`routing.severity.${rule.minSeverity}`) })]),
                  ].join(" · ")}
                </span>
                <span className="text-right text-muted-foreground">
                  {rule.channels.length === 0 ? t("routing.channels.none") : rule.channels.map(channelName).join(", ")}
                </span>
              </li>
            ))}
          </ol>
        </div>
        {idle.channelsOff.length + idle.unmatched.length > 0 && (
          <div className="flex flex-col gap-1 rounded-md border border-[var(--status-degraded)] px-3.5 py-3 text-xs text-muted-foreground">
            <span className="text-sm text-foreground">{t("routing.paste.idle")}</span>
            {idle.channelsOff.length > 0 && (
              <span>{t("routing.paste.channels-off", { channels: formatList(i18n.language, idle.channelsOff.map(channelName)) })}</span>
            )}
            {idle.unmatched.length > 0 && (
              <span>{t("routing.paste.unmatched", { targets: formatList(i18n.language, idle.unmatched.map(targetName)) })}</span>
            )}
          </div>
        )}
      </>
    );
  };

  const close = (): void => {
    setOpen(false);
    setPasting(false);
    setNotice(undefined);
    setDialogOpen(false);
  };

  useEffect(() => {
    return () => {
      setDialogOpen(false);
    };
  }, [setDialogOpen]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setOpen(true);
          setDialogOpen(true);
        } else {
          close();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="secondary" size="sm">
          {t(readOnly ? "action.view" : "action.edit-rules")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[min(48rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle>{t("settings.routing")}</DialogTitle>
          {/* `RoutingRules` opens with `routing.note`, which says this at
              length; a visible description here would be the same sentence
              twice. Kept for the accessible name Radix wants. */}
          <DialogDescription className="sr-only">{t("routing.note")}</DialogDescription>
        </DialogHeader>
        {/* `DialogBody`, not a bare child: the rules list plus the dry run is
            taller than the capped panel as soon as there are two rules, and
            `DialogContent` clips what it cannot fit. The body is the one part
            allowed to scroll, so the title and the close row stay put. */}
        <DialogBody>
          <RoutingRules
            routing={routing}
            channels={channels}
            services={services}
            quietHours={quietHours}
            onSave={(rules) => {
              setNotice(undefined);
              return save.mutateAsync(rules);
            }}
            saving={save.isPending}
            readOnly={readOnly}
          />
        </DialogBody>
        {/* Every edit saves itself, so there is nothing to confirm — the
            footer exists to give the dialog a deliberate way out that is not
            the 16px × in the corner. */}
        <DialogFooter showCloseButton className="sm:items-center">
          <div className="flex flex-1 flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" disabled={routing.rules.length === 0} onClick={() => void copy()}>
              {t("routing.copy")}
            </Button>
            {!readOnly && (
              <Button type="button" variant="outline" size="sm" disabled={save.isPending} onClick={() => setPasting(true)}>
                {t("routing.paste")}
              </Button>
            )}
            <span role="status" className={cn("text-sm", notice?.failed === true ? "text-destructive" : "text-muted-foreground")}>
              {notice?.text}
            </span>
            {notice?.before !== undefined && (
              <Button type="button" variant="ghost" size="sm" className="text-primary" disabled={save.isPending} onClick={() => undo(notice.before as RoutingRule[])}>
                {t("action.undo")}
              </Button>
            )}
          </div>
        </DialogFooter>
        {pasting && (
          <PasteJsonDialog
            title={t("routing.paste.title")}
            description={t("routing.paste.hint")}
            label={t("paste.label")}
            confirmLabel={t("routing.paste.confirm")}
            parse={(text) => {
              const read = readRules(text);
              if (read.ok) return read;
              return {
                ok: false,
                error:
                  read.reason === "rule"
                    ? t("routing.paste.bad-rule", { position: read.position })
                    : t(read.reason === "unreadable" ? "paste.unreadable" : "routing.paste.not-rules"),
              };
            }}
            preview={preview}
            onApply={replace}
            onClose={() => setPasting(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
