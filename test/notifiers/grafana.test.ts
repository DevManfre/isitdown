import { test } from "node:test";
import assert from "node:assert/strict";
import { createGrafanaNotifier } from "../../src/notifiers/grafana.notifier.ts";
import { ChannelError } from "../../src/notifiers/errors.ts";
import { jsonResponse, stubFetch } from "../helpers/fetchStub.ts";
import { AT, opened, resolved } from "./contract/fixtures.ts";
import type { NotificationPayload } from "../../src/core/types.ts";

const settings = { url: "https://grafana.example.com/", token: "glsa_fake", dashboardUid: "" };

type Annotation = { time?: number; timeEnd?: number; tags: string[]; text: string; dashboardUID?: string };

test("an opened incident posts a tagged point annotation and hands its id back", async () => {
  const stub = stubFetch(() => jsonResponse({ id: 42, message: "Annotation added" }));
  let ref: string | void;
  try {
    ref = await createGrafanaNotifier(settings).send(opened);
  } finally {
    stub.restore();
  }

  assert.equal(ref, "42");
  const [request] = stub.requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "https://grafana.example.com/api/annotations");
  assert.equal(request?.headers.authorization, "Bearer glsa_fake");
  const body = request?.body as Annotation;
  assert.equal(body.time, Date.parse(AT));
  assert.equal(body.timeEnd, undefined);
  assert.equal(body.dashboardUID, undefined, "no uid is an organization annotation");
  assert.deepEqual(body.tags.slice(0, 2), ["isitdown", "provider:github"]);
  assert.match(body.text, /GitHub/);
  assert.match(body.text, /API requests failing/);
  assert.match(body.text, /https:\/\/www\.githubstatus\.com/);
});

test("a dashboard uid pins the annotation to that dashboard", async () => {
  const stub = stubFetch(() => jsonResponse({ id: 1 }));
  try {
    await createGrafanaNotifier({ ...settings, dashboardUid: "isitdown" }).send(opened);
  } finally {
    stub.restore();
  }
  assert.equal((stub.requests[0]?.body as Annotation).dashboardUID, "isitdown");
});

test("an update rewrites the annotation's text and leaves it a point", async () => {
  const updated: NotificationPayload = {
    ...opened,
    change: { ...opened.change, kind: "incident_updated", incident: { ...opened.change.incident!, status: "identified" } },
  };
  const stub = stubFetch(() => jsonResponse({ message: "Annotation patched" }));
  try {
    await createGrafanaNotifier(settings).update?.(updated, "42");
  } finally {
    stub.restore();
  }

  const [request] = stub.requests;
  assert.equal(request?.method, "PATCH");
  assert.equal(request?.url, "https://grafana.example.com/api/annotations/42");
  const body = request?.body as Annotation;
  assert.equal(body.timeEnd, undefined);
  assert.ok(body.tags.includes("kind:incident_updated"));
});

test("the resolution sets timeEnd, turning the point into a region over the outage", async () => {
  const later = "2026-08-19T15:02:07.000Z";
  const stub = stubFetch(() => jsonResponse({ message: "Annotation patched" }));
  try {
    await createGrafanaNotifier(settings).update?.({ ...resolved, change: { ...resolved.change, at: later } }, "42");
  } finally {
    stub.restore();
  }
  const body = stub.requests[0]?.body as Annotation;
  assert.equal(body.timeEnd, Date.parse(later));
  assert.match(body.text, /RESOLVED/);
});

test("a resolution with nothing to edit still draws the region when the provider dated the incident", async () => {
  const started = "2026-08-19T14:00:00.000Z";
  const payload: NotificationPayload = {
    ...resolved,
    change: { ...resolved.change, incident: { ...resolved.change.incident!, createdAt: started } },
  };
  const stub = stubFetch(() => jsonResponse({ id: 7 }));
  try {
    await createGrafanaNotifier(settings).send(payload);
  } finally {
    stub.restore();
  }
  const body = stub.requests[0]?.body as Annotation;
  assert.equal(body.time, Date.parse(started));
  assert.equal(body.timeEnd, Date.parse(AT));
});

test("a refusal is a ChannelError in Grafana's words, without the token", async () => {
  const stub = stubFetch(() => jsonResponse({ message: "Unauthorized" }, 401));
  try {
    await assert.rejects(createGrafanaNotifier(settings).send(opened), (error: unknown) => {
      assert.ok(error instanceof ChannelError);
      assert.equal(error.status, 401);
      assert.match(error.message, /Unauthorized/);
      assert.doesNotMatch(error.message, /glsa_fake/);
      return true;
    });
    // A deleted annotation cannot be edited: the dispatcher sends a new one.
    await assert.rejects(createGrafanaNotifier(settings).update!(resolved, "42"), /edit failed: HTTP 401/);
  } finally {
    stub.restore();
  }
});

test("settings: the server must be an http URL and the token is required", () => {
  assert.throws(() => createGrafanaNotifier({ ...settings, url: "grafana.local" }), /url must be an http or https URL/);
  assert.throws(() => createGrafanaNotifier({ ...settings, token: "" }), /token is required/);
});
