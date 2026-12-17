import { test } from "node:test";
import assert from "node:assert/strict";
import { createDatadogNotifier } from "../../src/notifiers/datadog.notifier.ts";
import { ChannelError } from "../../src/notifiers/errors.ts";
import { jsonResponse, stubFetch } from "../helpers/fetchStub.ts";
import { AT, opened, resolved } from "./contract/fixtures.ts";
import type { NotificationPayload } from "../../src/core/types.ts";

const settings = { apiKey: "dd-fake-key", site: "" };

type Event = {
  title: string;
  text: string;
  aggregation_key: string;
  alert_type: string;
  date_happened: number;
  tags: string[];
};

async function sent(payload: NotificationPayload, extra: Record<string, string> = {}) {
  const stub = stubFetch(() => jsonResponse({ status: "ok" }, 202));
  try {
    await createDatadogNotifier({ ...settings, ...extra }).send(payload);
  } finally {
    stub.restore();
  }
  return stub.requests[0]!;
}

test("an opened incident posts an error event to US1 with the API key", async () => {
  const request = await sent(opened);
  assert.equal(request.url, "https://api.datadoghq.com/api/v1/events");
  assert.equal(request.headers["dd-api-key"], "dd-fake-key");
  const event = request.body as Event;
  assert.equal(event.alert_type, "error");
  assert.equal(event.date_happened, Date.parse(AT) / 1000);
  assert.match(event.title, /GitHub/);
  assert.match(event.text, /API requests failing/);
  assert.ok(event.tags.includes("provider:github"));
});

test("the site picks the account's region", async () => {
  const request = await sent(opened, { site: "datadoghq.eu" });
  assert.equal(request.url, "https://api.datadoghq.eu/api/v1/events");
});

test("opening, update and resolution share one aggregation key; the resolution is a success", async () => {
  const updated: NotificationPayload = {
    ...opened,
    change: { ...opened.change, kind: "incident_updated", incident: { ...opened.change.incident!, status: "identified" } },
  };
  const keys = [];
  for (const payload of [opened, updated, resolved]) keys.push((await sent(payload)).body as Event);
  assert.equal(new Set(keys.map((event) => event.aggregation_key)).size, 1);
  assert.ok(keys[0]!.aggregation_key.length <= 100);
  assert.equal(keys[2]!.alert_type, "success");
});

test("a key past Datadog's 100 characters is hashed, never cut", async () => {
  const long: NotificationPayload = {
    ...opened,
    change: { ...opened.change, incident: { ...opened.change.incident!, id: "x".repeat(200) } },
  };
  const other: NotificationPayload = {
    ...opened,
    change: { ...opened.change, incident: { ...opened.change.incident!, id: `${"x".repeat(199)}y` } },
  };
  const a = ((await sent(long)).body as Event).aggregation_key;
  const b = ((await sent(other)).body as Event).aggregation_key;
  assert.ok(a.length <= 100);
  assert.notEqual(a, b);
});

test("a refusal is a ChannelError in Datadog's words, without the key", async () => {
  const stub = stubFetch(() => jsonResponse({ errors: ["Forbidden"] }, 403));
  try {
    await assert.rejects(createDatadogNotifier(settings).send(opened), (error: unknown) => {
      assert.ok(error instanceof ChannelError);
      assert.equal(error.status, 403);
      assert.match(error.message, /Forbidden/);
      assert.doesNotMatch(error.message, /dd-fake-key/);
      return true;
    });
  } finally {
    stub.restore();
  }
});

test("settings: the API key is required and the site must be a bare host", () => {
  assert.throws(() => createDatadogNotifier({ ...settings, apiKey: "" }), /apiKey is required/);
  assert.throws(() => createDatadogNotifier({ ...settings, site: "evil.example/steal?" }), /site must be/);
  assert.throws(() => createDatadogNotifier({ ...settings, site: "https://datadoghq.eu" }), /site must be/);
});
