import { test } from "node:test";
import assert from "node:assert/strict";
import { colorFor, emojiFor, offersActions, renderMessage, renderParts, severityLabel } from "../../src/notifiers/formatting.ts";
import type { NotificationPayload, StatusChange } from "../../src/core/types.ts";

const service = { id: "github", name: "GitHub", statusUrl: "https://www.githubstatus.com" };

const payloadFor = (
  change: StatusChange,
  locale = "en",
  extra: Partial<NotificationPayload> = {},
): NotificationPayload => ({
  change,
  service,
  locale,
  ...extra,
});

const incident = {
  id: "i1",
  name: "API requests failing",
  impact: "major",
  status: "investigating",
  updatedAt: "2026-08-19T14:32:07.000Z",
};

const window = {
  id: "m1",
  name: "Scheduled database maintenance",
  status: "in_progress",
  startsAt: "2026-08-19T14:00:00.000Z",
  endsAt: "2026-08-19T16:00:00.000Z",
  componentIds: [],
};

const openEndedWindow = { ...window, endsAt: null };

test("each status has its own emoji and none is reused", () => {
  const emojis = (["operational", "degraded", "partial_outage", "major_outage", "unknown"] as const).map(
    emojiFor,
  );
  assert.equal(new Set(emojis).size, emojis.length);
  assert.equal(emojiFor("operational"), "🟢");
  assert.equal(emojiFor("major_outage"), "🔴");
});

test("the severity label is the translated status name, upper-cased", () => {
  assert.equal(severityLabel("major_outage", "en"), "MAJOR OUTAGE");
  assert.equal(severityLabel("operational", "it"), "OPERATIVO");
});

test("a status change renders both sides of the transition", () => {
  const message = renderMessage(
    payloadFor({
      kind: "status_change",
      providerId: "github",
      previousStatus: "operational",
      currentStatus: "major_outage",
      at: "2026-08-19T14:32:07.000Z",
    }),
  );
  assert.ok(message.startsWith("🔴 GitHub — MAJOR OUTAGE"), message);
  assert.ok(message.includes("Operational"));
  assert.ok(message.includes("Major outage"));
  assert.ok(message.includes("2026-08-19 14:32 UTC"));
  assert.ok(message.includes("https://www.githubstatus.com"));
});

test("an opened incident renders its title and lifecycle status", () => {
  const message = renderMessage(
    payloadFor({
      kind: "incident_opened",
      providerId: "github",
      currentStatus: "major_outage",
      incident,
      at: "2026-08-19T14:32:07.000Z",
    }),
  );
  assert.ok(message.includes("API requests failing"));
  assert.ok(message.includes("Investigating"));
});

test("a resolved incident is headed RESOLVED, not by the current status", () => {
  const message = renderMessage(
    payloadFor({
      kind: "incident_resolved",
      providerId: "github",
      previousStatus: "major_outage",
      currentStatus: "operational",
      incident,
      at: "2026-08-19T15:10:00.000Z",
    }),
  );
  assert.ok(message.startsWith("🟢 GitHub — RESOLVED"), message);
  assert.ok(message.includes("API requests failing"));
});

test("a monitoring degraded warning reports the failure count and last known status", () => {
  const message = renderMessage(
    payloadFor({
      kind: "monitoring_degraded",
      providerId: "github",
      currentStatus: "operational",
      failureCount: 5,
      at: "2026-08-19T14:32:07.000Z",
    }),
  );
  assert.ok(message.includes("5"));
  assert.ok(message.includes("Operational"));
  assert.ok(message.startsWith("⚪"), message);
});

test("a component change message names the component and uses its severity", () => {
  const text = renderMessage({
    change: {
      kind: "component_status_change",
      providerId: "github",
      previousStatus: "operational",
      currentStatus: "degraded",
      component: { id: "c1", name: "Actions" },
      at: "2026-08-19T14:05:00.000Z",
    },
    service: { id: "github", name: "GitHub", statusUrl: "https://www.githubstatus.com" },
    locale: "en",
  });
  assert.ok(text.startsWith("🟡"));
  assert.match(text, /GitHub — DEGRADED/);
  assert.match(text, /Component Actions changed from Operational to Degraded\./);
  assert.match(text, /https:\/\/www\.githubstatus\.com/);
});

test("an unknown provider lifecycle word falls through untranslated rather than blank", () => {
  const message = renderMessage(
    payloadFor({
      kind: "incident_opened",
      providerId: "github",
      currentStatus: "degraded",
      incident: { ...incident, status: "gremlins" },
      at: "2026-08-19T14:32:07.000Z",
    }),
  );
  assert.ok(message.includes("gremlins"));
});

test("no rendered message leaves an unfilled placeholder", () => {
  const changes: StatusChange[] = [
    { kind: "status_change", providerId: "github", previousStatus: "operational", currentStatus: "degraded", at: incident.updatedAt },
    { kind: "component_status_change", providerId: "github", previousStatus: "operational", currentStatus: "degraded", component: { id: "c1", name: "Actions" }, at: incident.updatedAt },
    { kind: "incident_opened", providerId: "github", currentStatus: "degraded", incident, at: incident.updatedAt },
    { kind: "incident_updated", providerId: "github", currentStatus: "degraded", incident, at: incident.updatedAt },
    { kind: "incident_resolved", providerId: "github", currentStatus: "operational", incident, at: incident.updatedAt },
    { kind: "monitoring_degraded", providerId: "github", currentStatus: "unknown", failureCount: 7, at: incident.updatedAt },
    { kind: "maintenance_started", providerId: "github", currentStatus: "operational", maintenance: window, at: window.startsAt },
    { kind: "maintenance_started", providerId: "github", currentStatus: "operational", maintenance: openEndedWindow, at: openEndedWindow.startsAt },
    { kind: "maintenance_ended", providerId: "github", currentStatus: "major_outage", maintenance: window, openIncidents: 2, at: window.endsAt as string },
    { kind: "maintenance_upcoming", providerId: "github", currentStatus: "operational", maintenance: window, startsInMinutes: 90, at: window.startsAt },
    { kind: "maintenance_upcoming", providerId: "github", currentStatus: "operational", maintenance: openEndedWindow, startsInMinutes: 30, at: openEndedWindow.startsAt },
  ];
  for (const locale of ["en", "it"]) {
    for (const change of changes) {
      const message = renderMessage(payloadFor(change, locale));
      assert.ok(!/\{\w+\}/.test(message), `${locale} ${change.kind}: ${message}`);
    }
  }
});

test("a starting window names the window and the provider", () => {
  const text = renderMessage(
    payloadFor({
      kind: "maintenance_started",
      providerId: "github",
      currentStatus: "operational",
      maintenance: window,
      at: window.startsAt,
    }),
  );
  assert.match(text, /Scheduled database maintenance/);
  assert.match(text, /GitHub/);
});

test("a starting window with no declared end says so instead of rendering nothing", () => {
  const text = renderMessage(
    payloadFor({
      kind: "maintenance_started",
      providerId: "github",
      currentStatus: "operational",
      maintenance: openEndedWindow,
      at: openEndedWindow.startsAt,
    }),
  );
  assert.match(text, /Ends: not stated/);
});

test("a window that ended clean says so", () => {
  const text = renderMessage(
    payloadFor({
      kind: "maintenance_ended",
      providerId: "github",
      currentStatus: "operational",
      maintenance: window,
      openIncidents: 0,
      at: window.endsAt,
    }),
  );
  assert.match(text, /Operational/);
});

test("a window that ended badly reports the state it left behind", () => {
  const text = renderMessage(
    payloadFor({
      kind: "maintenance_ended",
      providerId: "github",
      currentStatus: "major_outage",
      maintenance: window,
      openIncidents: 2,
      at: window.endsAt,
    }),
  );
  assert.match(text, /Major outage — 2 open incident\(s\)/);
});

test("both maintenance kinds render in italian too", () => {
  const started = renderMessage(
    payloadFor(
      {
        kind: "maintenance_started",
        providerId: "github",
        currentStatus: "operational",
        maintenance: window,
        at: window.startsAt,
      },
      "it",
    ),
  );
  assert.doesNotMatch(started, /notification\.maintenance/, "a missing key must not leak as a key");
  assert.match(started, /È iniziata una manutenzione programmata: Scheduled database maintenance/);

  const ended = renderMessage(
    payloadFor(
      {
        kind: "maintenance_ended",
        providerId: "github",
        currentStatus: "major_outage",
        maintenance: window,
        openIncidents: 2,
        at: window.endsAt,
      },
      "it",
    ),
  );
  assert.doesNotMatch(ended, /notification\.maintenance/, "a missing key must not leak as a key");
  // The same two facts the English assertion checks — the current status and
  // the open-incident count — in the wording the Italian catalog's native
  // review settled on (roadmap 5.15). The old "incidente/i aperto/i" read as
  // form-filling rather than Italian.
  assert.match(ended, /Stato attuale: Interruzione grave — incidenti aperti: 2/);
});

test("the italian rendering differs from the english one but keeps the same data", () => {
  const change: StatusChange = {
    kind: "incident_opened",
    providerId: "github",
    currentStatus: "degraded",
    incident,
    at: incident.updatedAt,
  };
  const en = renderMessage(payloadFor(change, "en"));
  const it = renderMessage(payloadFor(change, "it"));
  assert.notEqual(en, it);
  for (const message of [en, it]) {
    assert.ok(message.includes("API requests failing"));
    assert.ok(message.includes("2026-08-19 14:32 UTC"));
  }
});

test("the parts of a message are the same words the flat rendering uses", () => {
  const change: StatusChange = {
    kind: "incident_opened",
    providerId: "github",
    currentStatus: "major_outage",
    incident,
    at: incident.updatedAt,
  };
  const parts = renderParts(payloadFor(change));
  assert.equal(parts.heading, "🔴 GitHub — MAJOR OUTAGE");
  assert.ok(parts.detail.startsWith("Incident: API requests failing"), parts.detail);
  // The link is a channel-level affordance (an embed title, a Slack button), so
  // it is not repeated inside the detail.
  assert.ok(!parts.detail.includes(service.statusUrl), parts.detail);
  assert.equal(parts.url, service.statusUrl);
  assert.equal(renderMessage(payloadFor(change)).startsWith(parts.heading), true);
});

test("every change kind splits into a non-empty heading and detail", () => {
  const kinds: StatusChange[] = [
    { kind: "status_change", providerId: "github", previousStatus: "operational", currentStatus: "degraded", at: incident.updatedAt },
    {
      kind: "component_status_change",
      providerId: "github",
      previousStatus: "operational",
      currentStatus: "degraded",
      component: { id: "c1", name: "Actions" },
      at: incident.updatedAt,
    },
    { kind: "incident_opened", providerId: "github", currentStatus: "major_outage", incident, at: incident.updatedAt },
    { kind: "incident_updated", providerId: "github", currentStatus: "major_outage", incident, at: incident.updatedAt },
    { kind: "incident_resolved", providerId: "github", currentStatus: "operational", incident, at: incident.updatedAt },
    { kind: "maintenance_started", providerId: "github", currentStatus: "operational", maintenance: window, at: window.startsAt },
    { kind: "maintenance_ended", providerId: "github", currentStatus: "operational", maintenance: window, openIncidents: 0, at: window.endsAt },
    { kind: "maintenance_upcoming", providerId: "github", currentStatus: "operational", maintenance: window, startsInMinutes: 120, at: window.startsAt },
    { kind: "monitoring_degraded", providerId: "github", currentStatus: "unknown", failureCount: 5, at: incident.updatedAt },
    {
      kind: "channel_failing",
      providerId: "github",
      currentStatus: "unknown",
      channel: { id: "webhook", failures: 3, since: incident.updatedAt, error: "HTTP 500" },
      at: incident.updatedAt,
    },
  ];
  for (const change of kinds) {
    for (const locale of ["en", "it", "de", "fr", "es", "pt", "nl", "pl", "ja", "ko", "ru", "tr", "uk", "zh"]) {
      const parts = renderParts(payloadFor(change, locale));
      assert.ok(parts.heading.length > 0, `${change.kind}/${locale}: empty heading`);
      assert.ok(parts.detail.length > 0, `${change.kind}/${locale}: empty detail`);
      assert.ok(!parts.heading.includes("\n"), `${change.kind}/${locale}: heading is more than one line`);
    }
  }
});

test("a colour is defined for every status and severities never share one", () => {
  const colors = (["operational", "degraded", "partial_outage", "major_outage", "unknown"] as const).map(
    (status) => colorFor({ kind: "status_change", providerId: "github", currentStatus: status, at: incident.updatedAt }),
  );
  assert.equal(new Set(colors).size, colors.length);
  assert.equal(colors[3], 0xb91c1c);
});

test("maintenance and a monitoring warning do not borrow the provider's colour", () => {
  const maintenance = colorFor({
    kind: "maintenance_started",
    providerId: "github",
    currentStatus: "major_outage",
    maintenance: window,
    at: window.startsAt,
  });
  const monitoring = colorFor({
    kind: "monitoring_degraded",
    providerId: "github",
    currentStatus: "major_outage",
    failureCount: 5,
    at: incident.updatedAt,
  });
  assert.notEqual(maintenance, colorFor({ kind: "status_change", providerId: "github", currentStatus: "major_outage", at: incident.updatedAt }));
  assert.equal(monitoring, colorFor({ kind: "status_change", providerId: "github", currentStatus: "unknown", at: incident.updatedAt }));
});

test("a silent outage says what the disagreement means, per the provider's authority", () => {
  const change = (authority: "declared" | "observed"): StatusChange => ({
    kind: "silent_outage",
    providerId: "github",
    previousStatus: "operational",
    currentStatus: "major_outage",
    crossCheck: { probeId: "github-api", note: "connection refused", authority },
    at: "2026-08-19T14:32:07.000Z",
  });

  // Roadmap 9.1. With a declared page the news is that the page has not caught
  // up with its own service.
  const declared = renderMessage(payloadFor(change("declared")));
  assert.ok(declared.includes("The status page still reports"), declared);

  // With an observed one the page is an opinion and our reading is the record,
  // so the sentence stops implying the page was supposed to be right.
  const observed = renderMessage(payloadFor(change("observed")));
  assert.ok(observed.includes("this provider's record is what we measure"), observed);
  assert.ok(observed.includes("an opinion rather than the answer"), observed);

  // Both name the probe and carry its reason: the authority changes the
  // framing, never the evidence.
  for (const message of [declared, observed]) {
    assert.ok(message.includes("github-api"), message);
    assert.ok(message.includes("connection refused"), message);
  }
});

test("a shared failure names its probable cause only when one was declared", () => {
  const change = (cause?: string): StatusChange => ({
    kind: "correlated_outage",
    providerId: "vercel",
    currentStatus: "major_outage",
    correlated: {
      providerIds: ["vercel", "linear", "cloudflare"],
      windowMinutes: 10,
      ...(cause === undefined ? {} : { cause }),
    },
    at: "2026-08-19T14:32:07.000Z",
  });

  const named = renderMessage(payloadFor(change("cloudflare")));
  assert.ok(named.includes("Probable cause: cloudflare"), named);
  assert.ok(!renderMessage(payloadFor(change())).includes("Probable cause"));
});

test("the end of a shared failure says how many, how long, and the cause when one was declared", () => {
  const change = (cause?: string): StatusChange => ({
    kind: "correlated_resolved",
    providerId: "vercel",
    currentStatus: "operational",
    correlated: {
      providerIds: ["vercel", "linear", "cloudflare"],
      windowMinutes: 10,
      durationMinutes: 47,
      ...(cause === undefined ? {} : { cause }),
    },
    at: "2026-08-19T14:32:07.000Z",
  });

  const named = renderMessage(payloadFor(change("cloudflare")));
  assert.ok(named.includes("3 providers affected (vercel, linear, cloudflare), 47 min in all"), named);
  assert.ok(named.includes("Probable cause was cloudflare"), named);
  assert.ok(!renderMessage(payloadFor(change())).includes("Probable cause"));
});

test("a periodic report reads as figures, and leaves out the sections it has nothing for", () => {
  const report = (over: Partial<NonNullable<StatusChange["report"]>> = {}): StatusChange => ({
    kind: "periodic_report",
    providerId: "github",
    currentStatus: "unknown",
    report: {
      frequency: "weekly",
      from: "2026-10-12",
      to: "2026-10-18",
      fleetUptime: 99.456,
      incidentCount: 4,
      worst: [
        { providerId: "vercel", uptime: 97.1 },
        { providerId: "linear", uptime: 99.2 },
      ],
      sla: [{ providerId: "github", target: 99.9, spentMinutes: 21.6, budgetMinutes: 43.2 }],
      ...over,
    },
    at: "2026-10-19T00:05:00.000Z",
  });

  const full = renderMessage(payloadFor(report()));
  assert.ok(full.includes("weekly report, 2026-10-12 to 2026-10-18"), full);
  assert.ok(full.includes("Fleet uptime: 99.46%"), full);
  assert.ok(full.includes("Incidents: 4"), full);
  assert.ok(full.includes("• vercel — 97.10%"), full);
  assert.ok(full.includes("• github — 22 of 43 min (50%)"), full);

  const quiet = renderMessage(payloadFor(report({ worst: [], sla: [] })));
  assert.ok(quiet.includes("No provider had any downtime."), quiet);
  assert.ok(!quiet.includes("Error budget"), quiet);

  const blank = renderMessage(payloadFor(report({ fleetUptime: null, worst: [], sla: [] })));
  assert.ok(blank.includes("Nothing was measured in this period."), blank);
  assert.ok(!blank.includes("Fleet uptime"), blank);
});

// Roadmap 5.14.
test("a periodic report lists the starred providers under their own heading, measured or not", () => {
  const withStars = (favorites: NonNullable<StatusChange["report"]>["favorites"]): string =>
    renderMessage(
      payloadFor({
        kind: "periodic_report",
        providerId: "github",
        currentStatus: "unknown",
        report: {
          frequency: "weekly",
          from: "2026-10-12",
          to: "2026-10-18",
          fleetUptime: 99.5,
          incidentCount: 1,
          worst: [],
          favorites,
          sla: [],
        },
        at: "2026-10-19T00:05:00.000Z",
      }),
    );

  const text = withStars([
    { providerId: "github", uptime: 100 },
    { providerId: "linear", uptime: null },
  ]);
  assert.ok(text.includes("Starred providers:"), text);
  assert.ok(text.includes("• github — 100.00%"), text);
  assert.ok(text.includes("• linear — not measured"), text);

  assert.ok(!withStars([]).includes("Starred providers"), "no star, no heading");
  assert.ok(!withStars(undefined).includes("Starred providers"), "a report from before stars has none either");
});

test("a periodic report ignores the channel's template and carries no provider context", () => {
  const message = renderMessage({
    ...payloadFor({
      kind: "periodic_report",
      providerId: "github",
      currentStatus: "unknown",
      report: { frequency: "monthly", from: "2026-09-01", to: "2026-09-30", fleetUptime: 100, incidentCount: 0, worst: [], sla: [] },
      at: "2026-10-01T00:05:00.000Z",
    }),
    template: "CUSTOM {{provider}}",
    service: { id: "github", name: "GitHub", statusUrl: "https://x", impact: "deploys blocked", owner: "platform" },
  });
  assert.ok(message.includes("monthly report"), message);
  assert.ok(!message.includes("CUSTOM"), message);
  assert.ok(!message.includes("deploys blocked"), message);
});

test("an upcoming window says how soon and for how long, and is not a start", () => {
  const upcoming: StatusChange = {
    kind: "maintenance_upcoming",
    providerId: "github",
    currentStatus: "operational",
    maintenance: { ...window, startsAt: "2026-08-19T14:00:00.000Z", endsAt: "2026-08-19T14:30:00.000Z" },
    startsInMinutes: 120,
    at: "2026-08-19T12:00:00.000Z",
  };
  const message = renderMessage(payloadFor(upcoming, "en"));
  assert.ok(message.includes("2 h"), message);
  assert.ok(message.includes("30 min"), message);
  assert.ok(message.includes(window.name), message);
  assert.ok(!message.includes("has started"), message);
  const openEnded = renderMessage(payloadFor({ ...upcoming, maintenance: { ...window, endsAt: null } }, "en"));
  assert.ok(openEnded.includes("not stated"), openEnded);
});

// Roadmap 3.1: when a notification is worth Ack and Mute buttons.
test("buttons are offered on trouble that is still going, and on nothing else", () => {
  const trouble = (over: Partial<StatusChange>): StatusChange => ({
    kind: "status_change",
    providerId: "github",
    previousStatus: "operational",
    currentStatus: "major_outage",
    at: incident.updatedAt,
    ...over,
  });
  const offered: [string, StatusChange][] = [
    ["a status getting worse", trouble({})],
    ["a component getting worse", trouble({ kind: "component_status_change", component: { id: "c1", name: "Actions" } })],
    ["an incident opening", trouble({ kind: "incident_opened", incident })],
    ["an incident moving on", trouble({ kind: "incident_updated", incident })],
  ];
  for (const [label, change] of offered) {
    assert.equal(offersActions(payloadFor(change, "en", { interactive: true })), true, label);
  }

  const withheld: [string, StatusChange][] = [
    ["a recovery", trouble({ previousStatus: "major_outage", currentStatus: "operational" })],
    ["a resolved incident", trouble({ kind: "incident_resolved", currentStatus: "operational", incident })],
    ["a status we cannot read", trouble({ currentStatus: "unknown" })],
    ["our own fetching failing", trouble({ kind: "monitoring_degraded", currentStatus: "unknown", failureCount: 5 })],
    ["a maintenance window", trouble({ kind: "maintenance_started", currentStatus: "operational", maintenance: window })],
    ["a heads-up", trouble({ kind: "maintenance_upcoming", currentStatus: "operational", maintenance: window, startsInMinutes: 30 })],
    ["a slow page", trouble({ kind: "slow_status_page", currentStatus: "operational", latency: { latencyMs: 4000, medianMs: 200, thresholdMs: 1000 } })],
  ];
  for (const [label, change] of withheld) {
    assert.equal(offersActions(payloadFor(change, "en", { interactive: true })), false, label);
  }
});

test("no buttons unless the channel was marked interactive, nor on a digest", () => {
  const change: StatusChange = {
    kind: "status_change",
    providerId: "github",
    previousStatus: "operational",
    currentStatus: "major_outage",
    at: incident.updatedAt,
  };
  assert.equal(offersActions(payloadFor(change, "en")), false);
  const member = payloadFor(change, "en", { interactive: true });
  assert.equal(offersActions({ ...member, digest: { items: [member], windowMinutes: 15 } }), false);
});

// Roadmap 3.4.
test("a failing channel names the channel, the run and the last error, not the provider", () => {
  const message = renderMessage(
    payloadFor({
      kind: "channel_failing",
      providerId: "github",
      currentStatus: "unknown",
      channel: { id: "discord", failures: 4, since: "2026-08-16T09:00:00.000Z", error: "HTTP 401" },
      at: incident.updatedAt,
    }),
  );
  assert.match(message, /^⚪ IsItDown — channel discord failing/);
  assert.match(message, /4 message\(s\) in a row/);
  assert.match(message, /HTTP 401/);
  assert.doesNotMatch(message, /GitHub/);
});

// Roadmap 3.7.
test("a provider's impact and owner close the default message, and only when set", () => {
  const change: StatusChange = {
    kind: "status_change",
    providerId: "github",
    previousStatus: "operational",
    currentStatus: "major_outage",
    at: incident.updatedAt,
  };
  const plain = renderMessage(payloadFor(change));
  const withContext = renderMessage({
    ...payloadFor(change),
    service: { ...service, impact: "deploys blocked, CI stopped", owner: "@alice" },
  });
  assert.equal(withContext, `${plain}\n\nImpact: deploys blocked, CI stopped\nOwner: @alice`);
  const ownerOnly = renderMessage({ ...payloadFor(change, "it"), service: { ...service, owner: "@alice" } });
  assert.match(ownerOnly, /\n\nResponsabile: @alice$/);
  assert.doesNotMatch(ownerOnly, /Impatto/);
});

// Roadmap 5.1.
test("a provider's runbook hint closes the default message, under the owner", () => {
  const change: StatusChange = {
    kind: "status_change",
    providerId: "github",
    previousStatus: "operational",
    currentStatus: "major_outage",
    at: incident.updatedAt,
  };
  const plain = renderMessage(payloadFor(change));
  const withRunbook = renderMessage({
    ...payloadFor(change),
    service: { ...service, owner: "@alice", runbook: "https://wiki.example.com/gh" },
  });
  assert.equal(withRunbook, `${plain}\n\nOwner: @alice\nRunbook: https://wiki.example.com/gh`);
});

test("a template places impact and owner itself, so they are not appended twice", () => {
  const message = renderMessage({
    ...payloadFor({ kind: "status_change", providerId: "github", previousStatus: "operational", currentStatus: "degraded", at: incident.updatedAt }),
    service: { ...service, impact: "deploys blocked", owner: "@alice" },
    template: "{{provider}}: {{status}} ({{impact}}, ask {{owner}})",
  });
  assert.equal(message, "GitHub: Degraded (deploys blocked, ask @alice)");
});

// Roadmap 15.10.
test("a fire drill leads with the marker once, a template's {{message}} included", () => {
  const drill: StatusChange = {
    kind: "incident_opened",
    providerId: "github",
    currentStatus: "major_outage",
    incident,
    at: incident.updatedAt,
    drill: true,
  };
  const marker = "🧯 ESERCITAZIONE — non è un vero disservizio ·";
  const plain = renderMessage(payloadFor(drill, "it"));
  assert.ok(plain.startsWith(`${marker} `), plain);
  assert.ok(renderParts(payloadFor(drill, "it")).heading.startsWith(marker));

  const templated = renderMessage(payloadFor(drill, "it", { template: "PAGE {{message}}" }));
  assert.ok(templated.startsWith(`${marker} PAGE `), templated);
  assert.equal(templated.split(marker).length - 1, 1, "the marker appears once");
});

test("a digest marks only its drill lines, not its heading", () => {
  const real: StatusChange = {
    kind: "incident_opened",
    providerId: "github",
    currentStatus: "major_outage",
    incident,
    at: incident.updatedAt,
  };
  const drill = payloadFor({ ...real, drill: true });
  const other = payloadFor({ ...real, providerId: "slack" }, "en", { service: { ...service, id: "slack", name: "Slack" } });
  const message = renderMessage({ ...drill, digest: { items: [drill, other], windowMinutes: 15 } });
  const marked = message.split("\n").filter((line) => line.startsWith("🧯 FIRE DRILL"));
  assert.equal(marked.length, 1, message);
  assert.ok(marked[0]?.includes("GitHub"));
  assert.ok(!message.split("\n")[0]?.includes("FIRE DRILL"), "the digest's own heading is not marked");
});
