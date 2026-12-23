import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity,
  AlarmClock,
  AtSign,
  Bell,
  BellRing,
  ChevronRight,
  Cloud,
  Dog,
  Flame,
  Gauge,
  Hash,
  Mail,
  Megaphone,
  MessageCircle,
  MessageCircleMore,
  MessageSquareCode,
  MessageSquareMore,
  MessageSquareText,
  MessagesSquare,
  MonitorSmartphone,
  PhoneCall,
  Radio,
  RadioTower,
  Rocket,
  ScrollText,
  Send,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Smartphone,
  Users,
  Webhook,
} from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { FromFile, useManaged } from "@/components/settings/ManagedByFile.tsx";
import { useDeferredWrite, useSettingsToastReport } from "@/components/settings/SettingsToasts.tsx";
import { useChannelMutations, usePushDevices, usePushMutations } from "@/hooks/queries.ts";
import { useFieldProps } from "@/hooks/useBusy.tsx";
import { getPushKey } from "@/lib/api.ts";
import { pushSupported, subscribeThisBrowser } from "@/lib/push.ts";
import { cn } from "@/lib/utils.ts";
import { supportedLocales } from "@/lib/i18n.ts";
import type { DescribedChannel } from "@/lib/types.ts";
// The token names come from the notifier layer rather than being restated here:
// a token added there has to show up in this list, and a literal array would
// silently not.
import { TEMPLATE_TOKENS } from "../../../../notifiers/template.ts";

// Reason codes `subscribeThisBrowser` throws, mapped to copy that says what to
// do about them; anything else falls back to push.failed with the raw text.
const PUSH_FAILURE_KEYS: Record<string, string> = {
  denied: "push.denied",
  "push-service": "push.push-service",
  "push-service-brave": "push.push-service-brave",
};

/**
 * Browser push is the one channel whose target is the machine looking at the
 * dashboard, so enabling it needs a click *here* — the env vars alone cannot
 * deliver anything until a browser has subscribed.
 */
function PushDevices({
  channelEnabled, testAction,
}: {
  channelEnabled: boolean;
  testAction: ReactNode;
}) {
  const { t } = useTranslation();
  const devices = usePushDevices();
  const { add, remove } = usePushMutations();
  const toast = useSettingsToastReport();
  const defer = useDeferredWrite();
  // Devices whose removal is waiting out its Undo window: hidden at once, so the
  // list answers the click, while the write itself goes out afterwards.
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const supported = pushSupported();
  const forget = (id: string): void =>
    setRemoving((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });

  const enable = async (): Promise<void> => {
    try {
      const { publicKey } = await getPushKey();
      add.mutate(await subscribeThisBrowser(publicKey), {
        // The seeded webpush channel is disabled: registering a device while
        // the channel is off is the likeliest first run (set the two env
        // vars, click this button, never touch the switch), and it must not
        // promise delivery that will not happen.
        onSuccess: () =>
          toast("notifications", {
            text: channelEnabled ? t("push.enabled") : t("push.registered-channel-off"),
            tone: "ok",
          }),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const key = PUSH_FAILURE_KEYS[reason];
      toast("notifications", { text: key !== undefined ? t(key) : t("push.failed", { error: reason }), tone: "error" });
    }
  };

  if (!supported) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">{testAction}</div>
        <p className="text-xs text-muted-foreground">{t("push.unsupported")}</p>
      </div>
    );
  }

  const registered = (devices.data?.devices ?? []).filter((device) => !removing.has(device.id));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        {/* The channel asks for no settings, so these two are its whole action
            row: enabling this browser is the primary move, sending a test the
            secondary one — the same pair, in the same order, a channel with
            fields shows as Save and Send test. */}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={add.isPending} onClick={() => void enable()}>
            {t("push.enable")}
          </Button>
          {testAction}
        </div>
      </div>

      {/* The heading was a muted line of the same size as the device rows it
          labels, so the two read as one flat list. Kicker styling plus a
          bordered list gives the rows something to sit inside. */}
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-muted-foreground">{t("push.devices")}</span>
        {registered.length === 0 ? (
          <span className="text-xs text-muted-foreground">{t("push.no-devices")}</span>
        ) : (
          <div className="divide-y divide-border rounded-md border border-border">
            {registered.map((device) => (
              <div key={device.id} className="flex items-center justify-between gap-2 py-1 pl-3 pr-1">
                <span className="font-mono text-xs">{device.label}</span>
                <Button type="button" size="sm" variant="ghost" onClick={() => {
                    setRemoving((current) => new Set(current).add(device.id));
                    defer("notifications", {
                      text: t("toast.push.removed", { name: device.label }),
                      commit: () => remove.mutate(device.id, { onSettled: () => forget(device.id) }),
                      onUndo: () => forget(device.id),
                    });
                  }}>
                  {t("action.remove")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * What this channel says, as opposed to where it says it: the language it
 * writes in (roadmap 3.20) and the template it renders with (roadmap 3.15).
 *
 * Both save instantly, like every other preference on this page — the language
 * on pick, the template on blur, because a template is typed rather than chosen
 * and saving per keystroke would validate half-written tokens at the operator.
 * Shown for every channel including the fieldless ones: browser push has no
 * credential to configure and every reason to be readable in Italian.
 */
function ChannelMessage({ channel }: { channel: DescribedChannel }) {
  const { t } = useTranslation();
  const fieldProps = useFieldProps();
  const { patch } = useChannelMutations();
  const [template, setTemplate] = useState(channel.template);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);

  const localeId = `channel-${channel.id}-locale`;
  const templateId = `channel-${channel.id}-template`;

  const saveTemplate = (): void => {
    if (template === channel.template) return;
    setSaved(false);
    patch.mutate(
      { id: channel.id, patch: { template } },
      {
        onSuccess: () => {
          setProblem(undefined);
          setSaved(true);
        },
        // The server is the one that knows the token set, so its sentence is
        // the one shown — a second copy of the rules here is a second copy to
        // keep in step with `template.ts`.
        onError: (error: unknown) =>
          setProblem(t("channel.message.failed", { error: error instanceof Error ? error.message : String(error) })),
      },
    );
  };

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <span className="text-sm text-muted-foreground">{t("channel.message")}</span>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={localeId}>{t("channel.locale")}</Label>
        {/* An empty value is the fleet's own locale, which is why it is an
            option rather than an absent one: "inherit" has to be reachable
            again once a channel has been given a language of its own. */}
        <Select
          value={channel.locale === "" ? "default" : channel.locale}
          onValueChange={(next) =>
            patch.mutate({ id: channel.id, patch: { locale: next === "default" ? "" : next } })
          }
        >
          <SelectTrigger id={localeId} className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default">{t("channel.locale.default")}</SelectItem>
            {supportedLocales.map((locale) => (
              <SelectItem key={locale} value={locale}>
                {locale}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={templateId}>{t("channel.template")}</Label>
        <Textarea
          id={templateId}
          rows={3}
          className="font-mono text-xs"
          value={template}
          onChange={(event) => setTemplate(event.target.value)}
          {...fieldProps}
          // After the spread, deliberately: `fieldProps` carries its own
          // `onBlur` (it releases the poll hold), and letting the spread land
          // last would silently drop the save.
          onBlur={() => {
            fieldProps.onBlur();
            saveTemplate();
          }}
        />
        <p className="text-xs text-muted-foreground">{t("channel.template.hint")}</p>
        <p className="font-mono text-xs text-muted-foreground">
          {t("channel.template.tokens", { tokens: Object.keys(TEMPLATE_TOKENS).join(", ") })}
        </p>
        {problem !== undefined && <p className="text-xs text-destructive">{problem}</p>}
        {problem === undefined && saved && <p className="text-xs text-muted-foreground">{t("channel.template.saved")}</p>}
      </div>
    </div>
  );
}

/**
 * Which icon and which name a channel shows. Keyed by channel id, exhaustively
 * — a key built at runtime would be invisible to the catalog parity test — and
 * both lookups fall back to the id, so a channel this dashboard has never heard
 * of still renders a readable row instead of a blank one.
 */
const CHANNEL_ICONS: Record<string, typeof Bell> = {
  apprise: Share2,
  bark: Dog,
  bluesky: Cloud,
  discord: MessagesSquare,
  email: Mail,
  "google-chat": MessageSquareMore,
  gotify: BellRing,
  "grafana-oncall": Gauge,
  "incident-io": Flame,
  mastodon: AtSign,
  matrix: MessageSquareCode,
  mattermost: MessageCircle,
  mqtt: RadioTower,
  ntfy: Megaphone,
  opsgenie: Radio,
  pagerduty: Siren,
  pushover: Smartphone,
  rocketchat: Rocket,
  signal: ShieldCheck,
  slack: Hash,
  "splunk-oncall": Activity,
  squadcast: ShieldAlert,
  syslog: ScrollText,
  teams: Users,
  telegram: Send,
  "twilio-call": PhoneCall,
  "twilio-sms": MessageCircleMore,
  webhook: Webhook,
  webpush: MonitorSmartphone,
  zenduty: AlarmClock,
  zulip: MessageSquareText,
};

export const CHANNEL_NAME_KEYS: Record<string, string> = {
  apprise: "channel.name.apprise",
  bark: "channel.name.bark",
  bluesky: "channel.name.bluesky",
  discord: "channel.name.discord",
  email: "channel.name.email",
  "google-chat": "channel.name.google-chat",
  gotify: "channel.name.gotify",
  "grafana-oncall": "channel.name.grafana-oncall",
  "incident-io": "channel.name.incident-io",
  mastodon: "channel.name.mastodon",
  matrix: "channel.name.matrix",
  mattermost: "channel.name.mattermost",
  mqtt: "channel.name.mqtt",
  ntfy: "channel.name.ntfy",
  opsgenie: "channel.name.opsgenie",
  pagerduty: "channel.name.pagerduty",
  pushover: "channel.name.pushover",
  rocketchat: "channel.name.rocketchat",
  signal: "channel.name.signal",
  slack: "channel.name.slack",
  "splunk-oncall": "channel.name.splunk-oncall",
  squadcast: "channel.name.squadcast",
  syslog: "channel.name.syslog",
  teams: "channel.name.teams",
  telegram: "channel.name.telegram",
  "twilio-call": "channel.name.twilio-call",
  "twilio-sms": "channel.name.twilio-sms",
  webhook: "channel.name.webhook",
  webpush: "channel.name.webpush",
  zenduty: "channel.name.zenduty",
  zulip: "channel.name.zulip",
  grafana: "channel.name.grafana",
  datadog: "channel.name.datadog",
};

/**
 * Configured means every environment variable the channel *needs* resolves. An
 * optional credential — the webhook's signing secret — is offered to every
 * installation and set by few, so counting it would report a perfectly working
 * channel as incomplete.
 */
const isConfigured = (channel: DescribedChannel): boolean =>
  channel.fields.every((field) => field.isSet || field.optional === true);

/**
 * Active first, then configured but off, then anything whose environment is
 * incomplete. Within a band the server's order is kept, so a list does not
 * reshuffle for reasons the operator cannot see.
 */
export const channelRank = (channel: DescribedChannel): number =>
  channel.enabled ? 0 : isConfigured(channel) ? 1 : 2;

/**
 * One notification channel, collapsed to a single row: dot, icon, name, a badge
 * for the state its environment is in, and the enable switch. Everything that
 * used to be permanently on screen — the env-var-name fields, Save, Send test,
 * and browser push's device list — lives in the expansion.
 *
 * The switch sits *outside* the disclosure trigger: a control inside a button
 * is invalid, and the two answer different questions anyway ("is it on" vs
 * "what is it set to").
 */
export function ChannelRow({
  channel, open, onOpenChange,
}: {
  channel: DescribedChannel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const fieldProps = useFieldProps();
  // Roadmap 7.14: the file never holds a credential, so those boxes stay open.
  const managed = useManaged()?.channels.includes(channel.id) === true;
  const { patch, saveSecrets, clearSecret, test } = useChannelMutations();
  const toast = useSettingsToastReport();
  const defer = useDeferredWrite();
  // Credentials whose clearing is waiting out its Undo window, as `field`.
  const [clearing, setClearing] = useState<ReadonlySet<string>>(new Set());
  const unclear = (field: string): void =>
    setClearing((current) => {
      const next = new Set(current);
      next.delete(field);
      return next;
    });
  // Only what is being *changed* lives here: each field renders empty with the
  // stored variable name as its placeholder, so the hint can never be mistaken
  // for something the operator typed.
  const [envValues, setEnvValues] = useState<Record<string, string>>({});
  // The credential itself, held only until it is saved. Nothing reads one back
  // — the server never sends a value — so an emptied input is the whole state
  // an operator gets to see afterwards.
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  // Which environment variable carries which credential is a detail an operator
  // rarely touches, so it is asked for rather than shown.
  const [showEnvVars, setShowEnvVars] = useState(false);
  const fieldless = channel.fields.length === 0;
  const Icon = CHANNEL_ICONS[channel.id] ?? Bell;
  const nameKey = CHANNEL_NAME_KEYS[channel.id];
  const name = nameKey === undefined ? channel.id : t(nameKey);
  const configured = isConfigured(channel);

  const failed = (error: unknown): void =>
    toast("notifications", {
      text: t("channel.secret-failed", { error: error instanceof Error ? error.message : String(error) }),
      tone: "error",
    });

  const save = (): void => {
    const fields = Object.fromEntries(
      Object.entries(envValues)
        .map(([name, value]) => [`${name}Env`, value.trim()] as const)
        .filter(([, value]) => value !== ""),
    );
    const secrets = Object.fromEntries(
      Object.entries(secretValues)
        .map(([name, value]) => [name, value.trim()] as const)
        .filter(([, value]) => value !== ""),
    );
    // An untouched row is not an instruction to blank every reference.
    if (Object.keys(fields).length === 0 && Object.keys(secrets).length === 0) return;

    // A credential is written to whichever variable the channel names *now*, so
    // a click that renames the reference and fills it in one go has to land the
    // rename first or the value would go to the old variable.
    const saveSecretValues = (): void => {
      if (Object.keys(secrets).length === 0) return;
      saveSecrets.mutate(
        { id: channel.id, fields: secrets },
        {
          onSuccess: () => {
            setSecretValues({});
            toast("notifications", { text: t("channel.secret-saved"), tone: "ok" });
          },
          onError: failed,
        },
      );
    };

    if (Object.keys(fields).length === 0) {
      saveSecretValues();
      return;
    }
    patch.mutate(
      { id: channel.id, patch: { fields } },
      {
        onSuccess: () => {
          setEnvValues({});
          saveSecretValues();
        },
        onError: failed,
      },
    );
  };

  const sendTest = async (): Promise<void> => {
    const result = await test.mutateAsync(channel.id);
    toast(
      "notifications",
      result.ok
        ? { text: t("channel.test-ok"), tone: "ok" }
        : { text: t("channel.test-failed", { error: result.error }), tone: "error" },
    );
  };

  // Built here and handed down, because browser push shows the same button in
  // its own action row — next to "enable on this browser", where the two
  // things an operator can do to a channel with no settings belong together.
  const testButton = (
    <Button type="button" variant="ghost" size="sm" disabled={test.isPending} onClick={() => void sendTest()}>
      {t("action.send-test")}
    </Button>
  );

  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="panel-channel">
      <div className="flex items-center gap-2 py-2">
        <CollapsibleTrigger className="flex flex-1 items-center gap-2.5 text-left">
          {/* One glyph rotated, as in FleetGroups: Radix owns the state, and a
              second icon is a second thing that can disagree with it. */}
          <ChevronRight
            className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
          />
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ background: channel.enabled ? "var(--status-operational-fill)" : "var(--color-neutral-700)" }}
          />
          <Icon className={cn("size-4 shrink-0", channel.enabled ? "text-foreground" : "text-muted-foreground")} />
          <span className="text-sm font-medium">{name}</span>
          {/* With the fields shut, this badge is the only thing left saying a
              channel cannot actually send — so it says which of the two
              reasons applies rather than repeating the switch. */}
          <span
            className="ml-auto font-mono text-xs"
            style={{
              color: channel.enabled
                ? "var(--status-operational)"
                : configured
                  ? "var(--color-neutral-500)"
                  : "var(--status-degraded)",
            }}
          >
            {channel.enabled
              ? t("channel.enabled")
              : configured
                ? t("channel.ready")
                : t("channel.env-incomplete")}
          </span>
        </CollapsibleTrigger>
        {managed && <FromFile />}
        <Switch
          aria-label={`${name} — ${t(channel.enabled ? "channel.enabled" : "channel.disabled")}`}
          checked={channel.enabled}
          disabled={managed}
          onCheckedChange={(next) =>
            patch.mutate(
              { id: channel.id, patch: { enabled: next } },
              {
                onSuccess: () =>
                  toast("notifications", {
                    text: t(next ? "toast.channel.enabled" : "toast.channel.disabled", { name }),
                    tone: "ok",
                  }),
                onError: failed,
              },
            )
          }
        />
      </div>

      <CollapsibleContent>
        <div className="flex flex-col gap-3 pb-3 pl-6 pr-1">
        {channel.fields.map((field) => {
          const inputId = `channel-${channel.id}-${field.name}`;
          const valueId = `${inputId}-value`;
          const isSet = field.isSet && !clearing.has(field.name);
          return (
            <div key={field.name} className="flex flex-col gap-1.5">
              {/* The credential is the field: one box, because which variable
                  carries it is a detail almost nobody changes. Typing here saves
                  the value beside the database and puts it in this process's
                  environment, so the channel is live without a restart, and the
                  input renders empty whatever is stored — no route ever sends a
                  credential back. */}
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={valueId}>{field.name}</Label>
                <span
                  className="font-mono text-xs"
                  style={{
                    color: isSet
                      ? "var(--status-operational)"
                      : field.optional === true
                        ? "var(--color-muted-foreground)"
                        : "var(--status-degraded)",
                  }}
                >
                  {isSet
                    ? t("channel.env-set")
                    : field.optional === true
                      ? t("channel.env-optional")
                      : t("channel.env-missing")}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  id={valueId}
                  type="password"
                  autoComplete="new-password"
                  className="font-mono"
                  value={secretValues[field.name] ?? ""}
                  onChange={(event) => setSecretValues((prev) => ({ ...prev, [field.name]: event.target.value }))}
                  {...fieldProps}
                />
                {isSet && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={clearSecret.isPending}
                    onClick={() => {
                      setClearing((current) => new Set(current).add(field.name));
                      defer("notifications", {
                        text: t("channel.secret-cleared"),
                        commit: () =>
                          clearSecret.mutate(
                            { id: channel.id, field: field.name },
                            { onError: failed, onSettled: () => unclear(field.name) },
                          ),
                        onUndo: () => unclear(field.name),
                      });
                    }}
                  >
                    {t("action.clear")}
                  </Button>
                )}
              </div>

              {/* Which variable the value is read from: still editable, but out
                  of the way until asked for — an operator who has never heard
                  of it can configure a channel without meeting it. */}
              {showEnvVars && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <Label htmlFor={inputId} className="text-xs text-muted-foreground">
                    {t("field.env-var")}
                  </Label>
                  <Input
                    id={inputId}
                    className="font-mono"
                    placeholder={field.envVar}
                    disabled={managed}
                    value={envValues[field.name] ?? ""}
                    onChange={(event) => setEnvValues((prev) => ({ ...prev, [field.name]: event.target.value }))}
                    {...fieldProps}
                  />
                </div>
              )}
            </div>
          );
        })}

        {!fieldless && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={patch.isPending || saveSecrets.isPending} onClick={save}>
              {t("action.save")}
            </Button>
            {testButton}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={showEnvVars}
              onClick={() => setShowEnvVars((previous) => !previous)}
            >
              {t("channel.env-var-toggle")}
            </Button>
          </div>
        )}

        {channel.id === "webpush" && (
          <PushDevices channelEnabled={channel.enabled} testAction={testButton} />
        )}

        {/* Last in the body, under the credentials and the actions: a channel is
            configured before it is worth deciding how it reads. */}
        {managed && <p className="text-xs text-muted-foreground">{t("managed.channel")}</p>}
        <fieldset disabled={managed} className="contents">
          <ChannelMessage channel={channel} />
        </fieldset>

        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * What the list would otherwise make the operator count: how many channels are
 * on, and which. With every row shut, this is the only line that answers "would
 * a status change reach anyone at all".
 */
export function ChannelSummary({ channels }: { channels: DescribedChannel[] }) {
  const { t } = useTranslation();
  const active = channels.filter((channel) => channel.enabled);
  const names = active.map((channel) => {
    const key = CHANNEL_NAME_KEYS[channel.id];
    return key === undefined ? channel.id : t(key);
  });

  return (
    <div className="flex flex-col gap-1 pb-1">
      <span className="font-mono text-xs text-muted-foreground">
        {t("channel.summary.count", { count: active.length, total: channels.length })}
      </span>
      <span className="text-xs text-muted-foreground">
        {active.length === 0
          ? t("channel.summary.none")
          : t("channel.summary.sending", { channels: names.join(" · ") })}
      </span>
    </div>
  );
}
