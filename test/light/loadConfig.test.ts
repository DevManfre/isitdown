import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/light/config/loadConfig.ts";

async function configFile(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-config-"));
  const path = join(dir, "config.yml");
  await writeFile(path, body, "utf8");
  return path;
}

const FULL = `
pollIntervalMinutes: 5
requestTimeoutSeconds: 12
maxRetries: 2
failureThreshold: 4
locale: it

services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
  - name: Cloudflare
    id: cloudflare
    adapter: statuspage
    baseUrl: https://www.cloudflarestatus.com/
    enabled: false

notifications:
  telegram:
    enabled: true
    botToken: "\${TELEGRAM_BOT_TOKEN}"
    chatId: "\${TELEGRAM_CHAT_ID}"
  webhook:
    enabled: false
    url: "\${WEBHOOK_URL}"
`;

const MINIMAL = `
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
`;

test("a full file maps onto a runtime config with the polling keys flattened", async () => {
  const config = await loadConfig(await configFile(FULL), {
    TELEGRAM_BOT_TOKEN: "123:ABC",
    TELEGRAM_CHAT_ID: "-100",
  });

  assert.deepEqual(config.polling, {
    intervalMinutes: 5,
    requestTimeoutSeconds: 12,
    maxRetries: 2,
    failureThreshold: 4,
    adaptivePolling: true,
    confirmSamples: 1,
    adaptiveIntervalMinutes: 1,
    // Stable providers keep their own cadence until asked (roadmap 8.5).
    calmCeilingMinutes: 0,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  });
  assert.equal(config.locale, "it");
  assert.equal(config.services.length, 2);
  assert.equal(config.services[0]?.enabled, true);
  assert.equal(config.services[1]?.enabled, false);
  assert.equal(config.services[1]?.baseUrl, "https://www.cloudflarestatus.com", "trailing slash stripped");
});

test("environment references are substituted from the passed environment", async () => {
  const config = await loadConfig(await configFile(FULL), {
    TELEGRAM_BOT_TOKEN: "123:ABC",
    TELEGRAM_CHAT_ID: "-100",
  });
  const telegram = config.channels.find((channel) => channel.id === "telegram");
  assert.equal(telegram?.enabled, true);
  assert.equal(telegram?.settings["botToken"], "123:ABC");
  assert.equal(telegram?.settings["chatId"], "-100");
});

test("an environment reference also reads NAME_FILE, without the trailing newline (roadmap 9.4)", async () => {
  const secret = join(await mkdtemp(join(tmpdir(), "isitdown-secret-")), "token");
  await writeFile(secret, "123:ABC\n", "utf8");
  const config = await loadConfig(await configFile(FULL), {
    TELEGRAM_BOT_TOKEN_FILE: secret,
    TELEGRAM_CHAT_ID: "-100",
  });
  const telegram = config.channels.find((channel) => channel.id === "telegram");
  assert.equal(telegram?.settings["botToken"], "123:ABC");
});

test("a reference set both directly and as NAME_FILE is refused, naming both", async () => {
  const secret = join(await mkdtemp(join(tmpdir(), "isitdown-secret-")), "token");
  await writeFile(secret, "123:ABC", "utf8");
  await assert.rejects(
    loadConfig(await configFile(FULL), {
      TELEGRAM_BOT_TOKEN: "123:ABC",
      TELEGRAM_BOT_TOKEN_FILE: secret,
      TELEGRAM_CHAT_ID: "-100",
    }),
    /TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_TOKEN_FILE/,
  );
});

test("an enabled channel whose secret is unset is fatal and names the variable", async () => {
  await assert.rejects(
    loadConfig(await configFile(FULL), { TELEGRAM_CHAT_ID: "-100" }),
    /TELEGRAM_BOT_TOKEN/,
  );
});

test("a disabled channel with an unset variable is not an error", async () => {
  const config = await loadConfig(await configFile(FULL), {
    TELEGRAM_BOT_TOKEN: "123:ABC",
    TELEGRAM_CHAT_ID: "-100",
  });
  const webhook = config.channels.find((channel) => channel.id === "webhook");
  assert.equal(webhook?.enabled, false);
});

test("omitted optional keys fall back to the documented defaults", async () => {
  const config = await loadConfig(await configFile(MINIMAL), {});
  assert.deepEqual(config.polling, {
    intervalMinutes: 3,
    requestTimeoutSeconds: 8,
    maxRetries: 3,
    failureThreshold: 5,
    adaptivePolling: true,
    confirmSamples: 1,
    adaptiveIntervalMinutes: 1,
    // Stable providers keep their own cadence until asked (roadmap 8.5).
    calmCeilingMinutes: 0,
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  });
  assert.equal(config.locale, "en");
  assert.deepEqual(config.channels, []);
});

test("a missing file is fatal and names the path it looked for", async () => {
  const path = join(tmpdir(), "isitdown-does-not-exist", "config.yml");
  await assert.rejects(loadConfig(path, {}), new RegExp(path.replace(/[/\\]/g, ".")));
});

test("malformed YAML is fatal and names the file", async () => {
  const path = await configFile("services:\n  - name: [unclosed\n");
  await assert.rejects(loadConfig(path, {}), /config/i);
});

test("a schema violation names the offending path", async () => {
  const path = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
  - name: Broken
    id: broken
    adapter: statuspage
    baseUrl: not-a-url
`);
  await assert.rejects(loadConfig(path, {}), /services\.1\.baseUrl/);
});

test("a duplicate service id is fatal and names the id", async () => {
  const path = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
  - name: GitHub again
    id: github
    adapter: statuspage
    baseUrl: https://example.com
`);
  await assert.rejects(loadConfig(path, {}), /github/);
});

test("a config with no services is fatal — there would be nothing to poll", async () => {
  await assert.rejects(loadConfig(await configFile("services: []\n"), {}), /services/);
});

test("an unknown notification channel is fatal and names it", async () => {
  const path = await configFile(`${MINIMAL}
notifications:
  carrierPigeon:
    enabled: true
`);
  await assert.rejects(loadConfig(path, {}), /carrierPigeon/);
});

test("an unresolved reference outside a channel is left visible rather than blanked", async () => {
  const path = await configFile(`
services:
  - name: Local
    id: local
    adapter: statuspage
    baseUrl: "\${STATUS_BASE_URL}"
`);
  await assert.rejects(loadConfig(path, {}), /STATUS_BASE_URL/);
});

test("a config file with no routing block gets one catch-all rule", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
`);
  const config = await loadConfig(path, {});
  assert.deepEqual(config.rules, [
    { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
  ]);
});

test("an explicitly empty routing list gets one catch-all rule, same as an absent block", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
routing: []
`);
  const config = await loadConfig(path, {});
  assert.deepEqual(config.rules, [
    { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
  ]);
});

test("routing rules from the file keep their order and defaults", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
  slack:
    enabled: true
    webhookUrl: https://hooks.slack.com/services/x
routing:
  - provider: "*"
    classes: [status, incident]
    minSeverity: major_outage
    channels: [telegram]
  - provider: "*"
    channels: [slack]
`);
  const config = await loadConfig(path, {});
  assert.equal(config.rules.length, 2);
  assert.deepEqual(config.rules[0]?.channels, ["telegram"]);
  assert.equal(config.rules[0]?.minSeverity, "major_outage");
  assert.deepEqual(config.rules[1]?.classes, ["status", "incident", "maintenance", "monitoring"]);
  assert.equal(config.rules[1]?.minSeverity, "any");
});

test("a routing rule naming a channel the file does not define is fatal", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
routing:
  - provider: "*"
    channels: [pushover]
`);
  await assert.rejects(() => loadConfig(path, {}), /pushover/);
});

test("a routing rule naming a provider the file does not define is fatal", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
routing:
  - provider: sentry
    channels: [telegram]
`);
  await assert.rejects(() => loadConfig(path, {}), /sentry/);
});

test("a routing rule may target a group, a tag or a component of a provider the file defines", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
    group: deploy-path
    tags: [critical]
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
routing:
  - provider: group:deploy-path
    channels: [telegram]
  - provider: tag:critical
    channels: [telegram]
  - provider: github#api
    channels: []
`);
  const config = await loadConfig(path, {});
  assert.deepEqual(
    config.rules.map((rule) => rule.provider),
    ["group:deploy-path", "tag:critical", "github#api"],
  );
});

test("a routing rule naming a group, tag or provider no service carries is fatal", async () => {
  for (const target of ["group:nowhere", "tag:nothing", "sentry#api"]) {
    const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
    group: deploy-path
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
routing:
  - provider: "${target}"
    channels: [telegram]
`);
    await assert.rejects(() => loadConfig(path, {}), new RegExp(target.replace(/[#:]/g, ".")));
  }
});

test("an invalid routing rule is fatal and names the field", async () => {
  const path = await configFile(`
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
notifications: {}
routing:
  - provider: "*"
    minSeverity: critical
`);
  await assert.rejects(() => loadConfig(path, {}), /minSeverity/);
});

test("the file's adaptive polling keys reach the runtime config", async () => {
  // Roadmap 2.3. Both editions read the same shared polling schema, so the one
  // thing this edition has to get right is passing the file's keys through.
  const path = await configFile(`
adaptivePolling: false
adaptiveIntervalMinutes: 5
${MINIMAL}
`);

  const config = await loadConfig(path, {});

  assert.equal(config.polling.adaptivePolling, false);
  assert.equal(config.polling.adaptiveIntervalMinutes, 5);
});

test("an adaptive cadence of zero is refused rather than silently ignored", async () => {
  const path = await configFile(`
adaptiveIntervalMinutes: 0
${MINIMAL}
`);

  await assert.rejects(loadConfig(path, {}), /adaptiveIntervalMinutes/);
});

test("a file with no delivery block reads as every control off", async () => {
  // Which is what this edition did before the policy existed, and the reason
  // the defaults live in the shared schema rather than in a literal here.
  const config = await loadConfig(await configFile(MINIMAL), {});

  assert.deepEqual(config.delivery, {
    quietHours: {
      enabled: false,
      start: "23:00",
      end: "07:00",
      timeZone: "auto",
      minSeverity: "major_outage",
    },
    digest: { enabled: false, windowMinutes: 15, immediateFloor: "major_outage" },
    cap: { enabled: false, maxPerHour: 10 },
    updateInPlace: false,
    maintenanceNotice: { enabled: false, leadMinutes: 120 },
    escalation: { enabled: false, afterMinutes: 15, channel: "", minSeverity: "major_outage" },
    channelHealth: { enabled: false, afterFailures: 3 },
    incidentSummary: { enabled: false },
    coalesce: { enabled: false, windowMinutes: 2 },
    knownOutage: { enabled: false },
    report: { enabled: false, frequency: "weekly", channel: "" },
    onCall: { enabled: false, minSeverity: "major_outage", rotation: [], startsOn: "" },
    deliveryTest: { enabled: false },
    attachChart: false,
  });
});

test("the file's delivery block reaches the runtime config", async () => {
  const path = await configFile(`
delivery:
  quietHours:
    enabled: true
    start: "22:30"
    end: "06:45"
    timeZone: Europe/Rome
    minSeverity: partial_outage
  digest:
    enabled: true
    windowMinutes: 30
    immediateFloor: major_outage
  cap:
    enabled: true
    maxPerHour: 6
  updateInPlace: true
  maintenanceNotice:
    enabled: true
    leadMinutes: 90
  escalation:
    enabled: true
    afterMinutes: 30
    channel: pushover
${MINIMAL}
`);

  const config = await loadConfig(path, {});

  assert.deepEqual(config.delivery.quietHours, {
    enabled: true,
    start: "22:30",
    end: "06:45",
    timeZone: "Europe/Rome",
    minSeverity: "partial_outage",
  });
  assert.equal(config.delivery.digest.windowMinutes, 30);
  assert.equal(config.delivery.cap.maxPerHour, 6);
  assert.equal(config.delivery.updateInPlace, true);
  assert.deepEqual(config.delivery.maintenanceNotice, { enabled: true, leadMinutes: 90 });
  // The floor was not written, so it is the default rather than anything stricter.
  assert.deepEqual(config.delivery.escalation, {
    enabled: true,
    afterMinutes: 30,
    channel: "pushover",
    minSeverity: "major_outage",
  });
});

test("a half-configured delivery block keeps the defaults for the rest", async () => {
  const path = await configFile(`
delivery:
  cap:
    enabled: true
${MINIMAL}
`);

  const config = await loadConfig(path, {});

  assert.equal(config.delivery.cap.enabled, true);
  assert.equal(config.delivery.cap.maxPerHour, 10, "the ceiling still has its default");
  assert.equal(config.delivery.quietHours.enabled, false);
});

test("a quiet-hours window that is not a clock time is refused, not rounded", async () => {
  // A window read wrong is a night of silence or a night of noise, and this
  // edition is fatal on configuration it cannot understand.
  const path = await configFile(`
delivery:
  quietHours:
    start: "25:00"
${MINIMAL}
`);

  await assert.rejects(loadConfig(path, {}), /start/);
});

/**
 * A channel's own locale (roadmap 3.20) and template (roadmap 3.15), written in
 * the file where the rest of that channel is configured.
 */

test("a channel's locale and template are read off it, and kept out of its settings", async () => {
  const path = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com

notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
    locale: it
    template: "{{provider}} {{severity}}"
`);

  const config = await loadConfig(path, {});
  const [telegram] = config.channels;
  assert.equal(telegram?.locale, "it");
  assert.equal(telegram?.template, "{{provider}} {{severity}}");
  // The notifier factory validates what it is handed, and neither of these is a
  // transport setting it has a schema for.
  assert.deepEqual(Object.keys(telegram?.settings ?? {}).sort(), ["botToken", "chatId"]);
});

test("a channel with neither reads exactly as it did before they existed", async () => {
  const path = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com

notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
`);

  const [telegram] = (await loadConfig(path, {})).channels;
  assert.equal(telegram?.locale, undefined);
  assert.equal(telegram?.template, undefined);
});

test("a template naming a token nothing resolves is refused at load, by name", async () => {
  const path = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com

notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
    template: "{{provder}} is down"
`);

  // A typo that survives to an outage reads as `{{provder}}` to whoever is
  // being paged, so the container refuses to start on it.
  await assert.rejects(loadConfig(path, {}), /notifications\.telegram\.template.*\{\{provder\}\}/s);
});

test("a cadence in seconds on a status page is fatal, and fine on a probe", async () => {
  const page = await configFile(`
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
    intervalSeconds: 15
`);
  await assert.rejects(loadConfig(page, {}), /github.*only for a probe/);

  const probe = await configFile(`
services:
  - name: API
    id: api
    adapter: http
    baseUrl: https://api.example.com
    intervalSeconds: 15
`);
  assert.equal((await loadConfig(probe, {})).services[0]?.intervalSeconds, 15);
});

// Roadmap 3.5 and 3.7.
const WITH_RECIPIENTS = (channels: string) => `
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
    impact: deploys blocked, CI stopped
    owner: "@alice"
notifications:
  telegram:
    enabled: true
    botToken: t
    chatId: c
  webhook:
    enabled: true
    url: https://example.com/hook
recipients:
  - id: alice
    name: Alice
    channels: ${channels}
`;

test("recipients and a provider's impact and owner are read from the file", async () => {
  const config = await loadConfig(await configFile(WITH_RECIPIENTS("[telegram, webhook]")), {});
  assert.deepEqual(config.recipients, [{ id: "alice", name: "Alice", channels: ["telegram", "webhook"] }]);
  assert.equal(config.services[0]?.impact, "deploys blocked, CI stopped");
  assert.equal(config.services[0]?.owner, "@alice");
});

test("a file with no recipients block has none", async () => {
  const config = await loadConfig(await configFile(FULL), {
    TELEGRAM_BOT_TOKEN: "123:ABC",
    TELEGRAM_CHAT_ID: "-100",
  });
  assert.deepEqual(config.recipients, []);
});

test("a recipient naming a channel the file does not define is fatal", async () => {
  const path = await configFile(WITH_RECIPIENTS("[telegram, pushover]"));
  await assert.rejects(() => loadConfig(path, {}), /pushover/);
});

test("a recipient with one channel, or a channel in two recipients, is refused", async () => {
  await assert.rejects(async () => loadConfig(await configFile(WITH_RECIPIENTS("[telegram]")), {}), /at least two channels/);
  const shared = `${WITH_RECIPIENTS("[telegram, webhook]")}  - id: bob
    name: Bob
    channels: [webhook, telegram]
`;
  await assert.rejects(async () => loadConfig(await configFile(shared), {}), /already belongs to recipient/);
});

test("the file's incidentSummary, coalesce and knownOutage blocks reach the runtime config", async () => {
  const path = await configFile(`
delivery:
  incidentSummary:
    enabled: true
  coalesce:
    enabled: true
    windowMinutes: 4
  knownOutage:
    enabled: true
${MINIMAL}
`);
  const config = await loadConfig(path, {});

  assert.deepEqual(config.delivery.incidentSummary, { enabled: true });
  assert.deepEqual(config.delivery.coalesce, { enabled: true, windowMinutes: 4 });
  assert.deepEqual(config.delivery.knownOutage, { enabled: true });
});

test("the file's report block reaches the runtime config", async () => {
  const path = await configFile(`
delivery:
  report:
    enabled: true
    frequency: monthly
    channel: slack
${MINIMAL}
`);
  const config = await loadConfig(path, {});

  assert.deepEqual(config.delivery.report, { enabled: true, frequency: "monthly", channel: "slack" });
});

test("egress.allow reaches the egress policy, and a malformed entry refuses the file", async (t) => {
  const { readOutboundPolicy, resetOutbound } = await import("../../src/core/outboundPolicy.ts");
  t.after(resetOutbound);
  const base = `
services:
  - name: NAS
    id: nas
    adapter: http
    baseUrl: http://nas.lan
`;
  await loadConfig(await configFile(`${base}egress:\n  allow: ["10.0.0.0/8", "NAS.lan"]\n`), {});
  assert.deepEqual(readOutboundPolicy({}).allow, ["10.0.0.0/8", "nas.lan"]);

  await assert.rejects(
    loadConfig(await configFile(`${base}egress:\n  allow: ["10.0.0.0/33"]\n`), {}),
    /egress\.allow entry "10\.0\.0\.0\/33" is neither an address, a CIDR range nor a host name/,
  );
});

test("heartbeat: url and failUrl from the environment, method in any case; a broken one refuses the file", async () => {
  const base = `
services:
  - name: GitHub
    id: github
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
`;
  const config = await loadConfig(
    await configFile(`${base}heartbeat:\n  url: \${HC_URL}\n  failUrl: \${HC_URL}/fail\n  method: post\n`),
    { HC_URL: "https://hc-ping.com/abc" },
  );
  assert.deepEqual(config.heartbeat, {
    url: "https://hc-ping.com/abc",
    failUrl: "https://hc-ping.com/abc/fail",
    method: "POST",
  });

  const without = await loadConfig(await configFile(base), {});
  assert.equal(without.heartbeat, undefined, "absent, the environment's heartbeat applies");

  await assert.rejects(loadConfig(await configFile(`${base}heartbeat:\n  method: GET\n`), {}), /heartbeat/);
  await assert.rejects(loadConfig(await configFile(`${base}heartbeat:\n  url: hc-ping.com/abc\n`), {}), /heartbeat/);
});
