#!/usr/bin/env node
// Complexity budget (roadmap 16.5): the bundle budget's mechanism, applied to
// what the inventory (16.1) counts. Each figure below has a ceiling; CI warns
// when the tree goes over one. A warning, not a failure — at least to begin
// with: the point is that growth is seen the moment it lands, not that it is
// forbidden ("remove before you add", 16.6, makes it a choice, not a ban).
//
// The ceilings are today's figures, not today's plus headroom: any addition
// warns, and silencing it means raising the ceiling here, in a commit of its
// own that says why and names the Linear issue that justifies it — the same
// discipline as tools/bundle-budget.mjs. A removal leaves room under its
// ceiling for one later addition; it is not lowered automatically.
//
// CLI: node tools/complexity-budget.mjs  (npm run check:complexity)

import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inventory } from "./complexity-inventory.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Ceilings, measured on 2026-11-21 (v2.46.1). Raise one only in its own
 * commit, with a line here: from -> to, what grew, the Linear issue.
 */
export const BUDGET = {
  // +3 (heartbeat.url, .failUrl, .method): IsItDown's own dead-man's switch,
  // ALE-89 (roadmap 10.5) — the only way to learn the container is gone.
  // 253 -> 256 (+3: publicPage.visible, .alias, .detail): per-provider privacy
  // on the public status page, ALE-102 (roadmap 9.12) — an operator who
  // publishes the page must be able to keep a provider off it or renamed.
  // 256 -> 257 (+1: calmCeilingMinutes): stable providers read less often,
  // ALE-109 (roadmap 8.5). One number, 0 = off, rather than a switch plus a
  // ceiling: the ceiling is the only thing an operator has to decide.
  // 257 -> 259 (+2: include, history.keep): config.yml fragments, ALE-113
  // (roadmap 11.4), so a long fleet can be split per team; and how many months
  // of the transitions log to keep, ALE-114 (roadmap 11.3) — rotation is by
  // month and fixed, so the count of months is the one thing left to decide.
  // 259 -> 260 (+1: notifications.mqtt.discovery): Home Assistant entities over
  // MQTT discovery, ALE-130 (roadmap 7.6). A switch on the channel that already
  // holds the broker, rather than a second broker block; off by default, since
  // publishing under homeassistant/ is not something to do unasked.
  // 260 -> 271 (+11: notifications.grafana.{enabled,url,token,dashboardUid,
  // locale,template}, notifications.datadog.{enabled,apiKey,site,locale,
  // template}): notifiers that write on graphs, ALE-126 (roadmap 7.2). Each a
  // channel like any other, through the shared Notifier interface and routing;
  // no new concept, only the settings each service needs.
  // 271 -> 272 (+1: kumaPush): the fleet mirrored into Uptime Kuma, ALE-132
  // (roadmap 7.13). One map rather than a channel: it is a state every cycle,
  // not a notification, and reuses the routing targets.
  configKeys: 272,
  // +3 (HEARTBEAT_URL, _FAIL_URL, _METHOD), same issue: the UI edition has no
  // config.yml, so the environment is its only way in. The proxy variables of
  // ALE-141 (10.7) are read by Node itself and add nothing here.
  // 44 -> 49 (+5: BACKUP_CRON, _KEEP, _DIR, _WEBDAV_URL, _S3_URL): scheduled
  // backups, ALE-87 (roadmap 10.1). The folder is a mount, so environment
  // only; the S3 keys ride in the URL rather than as four AWS_* variables.
  // 49 -> 51 (+2: ISITDOWN_URL, ISITDOWN_TOKEN): `isitdown status`, ALE-116
  // (roadmap 12.2) — a script names its instance once, not on every call.
  // 51 -> 53 (+2: TRUSTED_PROXY, IDENTITY_HEADER): identity from a trusted reverse proxy, ALE-99
  // 53 -> 55 (+2: SECRETS_KEY, SECRETS_KEY_PREVIOUS): saved credentials encrypted
  // at rest, ALE-98 (roadmap 9.8). The key cannot live in the volume it protects,
  // so the environment is the only place for it; the previous key makes rotation
  // a restart rather than a re-entry of every credential.
  // 55 -> 56 (+1: RATE_LIMITS): rate limiting of writes and of /push, ALE-97
  // (roadmap 9.9). One variable for three buckets, with defaults that need no
  // setting; `off` is there for a test rig or a proxy that limits already.
  // 56 -> 57 (+1: DASHBOARD_PASSPHRASE): one shared passphrase for the dashboard,
  // ALE-100 (roadmap 9.2). A secret, so environment only (with its _FILE form);
  // the session length is fixed at 30 days rather than a second variable.
  // 57 -> 58 (+1: XDG_CACHE_HOME): `isitdown prompt` keeps its cache where
  // the XDG spec says caches go (ALE-120, roadmap 12.3). Not a new knob of
  // ours — a standard variable the operator's shell already sets, or not.
  // 58 -> 60 (+2: LIGHT_HTTP_PORT, DATA_PATH in the CLI): the Light edition's
  // optional health/metrics port, ALE-115 (roadmap 11.1) — off when unset, and
  // its host reuses BIND_HOST rather than a LIGHT_HTTP_HOST of its own. The
  // other is not new: `isitdown history`/`report` (ALE-114) read the Light
  // edition's own DATA_PATH to find its log, counted again for the CLI.
  // 60 -> 64 (+4: SLACK_APP_TOKEN, SLACK_COMMAND_CHANNEL_IDS, DISCORD_BOT_TOKEN,
  // DISCORD_COMMAND_CHANNEL_IDS): chatops on Slack and Discord, ALE-128 (roadmap
  // 7.10). Two per app and no *_CHATOPS switch: the token is the opt-in, and the
  // channel list has no default because the alert webhooks name no channel.
  // 64 -> 66 (+2: SEED_CONFIG, SEED_PROVIDERS): the UI edition's first-boot
  // seed, ALE-144 (roadmap 10.16) — read once into an empty database, then
  // ignored. Two rather than one because a deploy that only wants a few catalog
  // providers should not have to mount a file; setting both is refused.
  // 66 -> 69 (+3: DEMO_SEED, DEMO_SEED_VALUE, DEMO_SEED_LIVE): the demo seed,
  // ALE-142 (roadmap 10.13) — ninety days of seeded history for the public
  // demo and the documentation's screenshots. The seed value is what makes the
  // screenshots stable; the live switch is the one way to keep a demo's past
  // and still read the real pages.
  // 69 -> 72 (+3): KUMA_PUSH, ALE-132 (roadmap 7.13), the UI edition's only way
  // in; CONFIG_SOURCE and CONFIG_SOURCE_TOKEN, ALE-133 (roadmap 7.14): the
  // dashboard follows a config.yml, by path or by address, so no second
  // variable for the repository, the ref or the interval.
  // 72 -> 77 (+3: SLACK_BOT_TOKEN, SLACK_TOPIC_CHANNEL_ID, DISCORD_TOPIC_CHANNEL_ID):
  // the fleet's state as a channel topic, ALE-129 (roadmap 7.12). Environment
  // only, no config.yml keys and no switch: naming the channel is the opt-in,
  // and Discord reuses the chatops bot's token. The other two are not new: the
  // inventory counts per subsystem, and two Discord variables are read in two.
  // 77 -> 78 (+1: KUBERNETES_SERVICE_HOST), ALE-158 (roadmap 10.14): not a
  // setting. The cluster puts it in every pod, and reading it is how the
  // dashboard offers the Helm command there instead of the Compose one.
  // 78 -> 79 (+1: DEMO_MODE), ALE-157 (roadmap 10.12): the public demo. One
  // switch for the seed, the refused writes and the closed way out, because a
  // demo with only two of the three is an open instance on the Internet.
  envVars: 79,
  subsystems: 9,
  // 13 -> 14 (+1: deploy/systemd/isitdown.service): the Light edition as a
  // hardened systemd service for a Node install, ALE-148 (roadmap 10.8). One
  // file, no code; the base the .deb/.rpm, AUR and Nix packages would build on.
  // 14 -> 22 (+8: casaos, umbrel, truenas, synology, portainer, coolify,
  // dokploy, caprover): one manifest per homelab platform, ALE-153, ALE-154 and
  // ALE-155 (roadmap 10.11). No application code; all community packaging.
  // 22 -> 23 (+1: deploy/packages/nfpm.yaml): the Light edition as a .deb and an
  // .rpm, ALE-150 (roadmap 10.8). It wraps the systemd unit and adds no
  // application code; the single binary it takes over from leaves in 3.0.
  targets: 23,
  adapters: 30,
  // 31 -> 33 (+2: grafana, datadog): annotations and events on the operator's
  // own graphs, ALE-126 (roadmap 7.2).
  channels: 33,
};

const LABELS = {
  configKeys: "config.yml keys",
  envVars: "Environment variables",
  subsystems: "Subsystems",
  targets: "Build and packaging targets",
  adapters: "Adapters",
  channels: "Notification channels",
};

/** One adapter is one `*.adapter.ts`, one channel one `*.notifier.ts` (CLAUDE.md conventions). */
const countFiles = (root, dir, suffix) => readdirSync(join(root, dir)).filter((name) => name.endsWith(suffix)).length;

/** Today's figures for every budgeted measure, from the tree at `root`. */
export async function measure(root = ROOT) {
  const { rows } = await inventory(root);
  const total = rows.at(-1);
  return {
    configKeys: total.configKeys,
    envVars: total.envVars,
    subsystems: rows.length - 1,
    targets: total.targets,
    adapters: countFiles(root, "src/adapters", ".adapter.ts"),
    channels: countFiles(root, "src/notifiers", ".notifier.ts"),
  };
}

/**
 * @param {Record<string, number>} figures
 * @param {Record<string, number>} budget
 * @returns {{ rows: { key: string, label: string, value: number, ceiling: number, over: boolean }[], over: { key: string, label: string, value: number, ceiling: number }[] }}
 */
export function checkBudget(figures, budget = BUDGET) {
  const rows = Object.keys(budget).map((key) => ({
    key,
    label: LABELS[key] ?? key,
    value: figures[key] ?? 0,
    ceiling: budget[key],
    over: (figures[key] ?? 0) > budget[key],
  }));
  return { rows, over: rows.filter((row) => row.over) };
}

/** The job summary: one row per measure, the over ones marked. */
export function render({ rows }) {
  return [
    "### Complexity budget",
    "",
    "| Measure | Today | Ceiling | |",
    "|---|--:|--:|---|",
    ...rows.map((row) => `| ${row.label} | ${row.value} | ${row.ceiling} | ${row.over ? "**over**" : "ok"} |`),
  ].join("\n");
}

if (process.argv[1]?.endsWith("complexity-budget.mjs")) {
  const result = checkBudget(await measure());
  const markdown = render(result);
  process.stdout.write(`${markdown}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  for (const row of result.over) {
    process.stdout.write(
      `::warning title=Complexity budget::${row.label}: ${row.value}, over its ceiling of ${row.ceiling}. Raise it in tools/complexity-budget.mjs in a commit of its own, saying why and naming the Linear issue — or remove something first (roadmap 16.6)\n`,
    );
  }
}
