import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import { diffConfigYaml, exportConfigYaml, importConfigYaml } from "../../src/ui/configFile.ts";

const silent = createLogger("error", () => {});

async function runtime() {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-configfile-fields-"));
  return buildUiRuntime({ dbPath: join(dir, "isitdown.db"), env: {}, logger: silent, seedProviders: false });
}

const FULL = `
pollIntervalMinutes: 4
services:
  - id: page
    name: Page
    adapter: statuspage
    baseUrl: https://status.page.test
  - id: kitchen-sink
    name: Kitchen sink
    adapter: http
    baseUrl: https://api.example.com/health
    intervalSeconds: 30
    options:
      expectStatus: "204"
    mutedUntil: "2099-01-01T00:00:00.000Z"
    components:
      - id: c1
        name: Component one
    scopeToComponents: true
    favorite: true
    group: stack
    dependsOn: [aws]
    crossChecks: page
    slaTarget: 99.9
    outageCostPerHour: 1200
    impact: Checkout stops
    owner: platform
    runbook: "Restart the pods"
    tags: [prod, eu]
    muteSchedules:
      - from: "2099-01-01T00:00:00+00:00"
        until: "2099-01-02T00:00:00+00:00"
    maintenanceWindows:
      - title: Planned
        startsAt: "2099-02-01T00:00:00+00:00"
        endsAt: "2099-02-01T02:00:00+00:00"
`;

test("every optional provider field survives an import and the export that follows it", async () => {
  const app = await runtime();
  try {
    const report = importConfigYaml(app.db, FULL, silent);
    assert.deepEqual(report.added.sort(), ["kitchen-sink", "page"]);
    const exported = parse(exportConfigYaml(app.db, silent)) as { services: Record<string, unknown>[] };
    const sink = exported.services.find((s) => s["id"] === "kitchen-sink");
    assert.ok(sink);
    assert.equal(sink["intervalSeconds"], 30);
    assert.deepEqual(sink["options"], { expectStatus: "204" });
    assert.equal(sink["mutedUntil"], "2099-01-01T00:00:00.000Z");
    assert.deepEqual(sink["components"], [{ id: "c1", name: "Component one" }]);
    for (const [key, value] of Object.entries({
      scopeToComponents: true, favorite: true, group: "stack", dependsOn: ["aws"], crossChecks: "page", slaTarget: 99.9,
      outageCostPerHour: 1200, impact: "Checkout stops", owner: "platform", runbook: "Restart the pods", tags: ["prod", "eu"],
    })) {
      assert.deepEqual(sink[key], value, key);
    }
    assert.equal((sink["muteSchedules"] as unknown[]).length, 1);
    assert.equal((sink["maintenanceWindows"] as unknown[]).length, 1);
    const plain = exported.services.find((s) => s["id"] === "page");
    for (const key of ["intervalSeconds", "options", "mutedUntil", "components", "favorite", "group", "dependsOn", "tags", "impact", "owner"]) {
      assert.equal(plain?.[key], undefined, `${key} is left out when unset`);
    }
  } finally {
    await app.close();
  }
});

test("a service the file later drops every optional field of has them all cleared, not kept", async () => {
  const app = await runtime();
  try {
    importConfigYaml(app.db, FULL, silent);
    importConfigYaml(
      app.db,
      `services:\n  - id: kitchen-sink\n    name: Kitchen sink\n    adapter: http\n    baseUrl: https://api.example.com/health\n  - id: page\n    name: Page\n    adapter: statuspage\n    baseUrl: https://status.page.test\n`,
      silent,
    );
    const sink = (parse(exportConfigYaml(app.db, silent)) as { services: Record<string, unknown>[] }).services.find((s) => s["id"] === "kitchen-sink");
    assert.ok(sink);
    for (const key of ["intervalSeconds", "group", "dependsOn", "crossChecks", "slaTarget", "outageCostPerHour", "impact", "owner", "runbook", "tags", "muteSchedules", "maintenanceWindows"]) {
      assert.equal(sink[key], undefined, `${key} is cleared`);
    }
  } finally {
    await app.close();
  }
});

test("the preview of the same file says nothing changes, and of a different one says what", async () => {
  const app = await runtime();
  try {
    importConfigYaml(app.db, FULL, silent);
    assert.equal(diffConfigYaml(app.db, exportConfigYaml(app.db, silent), silent).empty, true);
    const changed = FULL.replace("slaTarget: 99.9", "slaTarget: 99.5").replace("tags: [prod, eu]", "tags: [prod]");
    const diff = diffConfigYaml(app.db, changed, silent);
    assert.equal(diff.empty, false);
    const entry = diff.services.changed.find((c) => c.id === "kitchen-sink");
    assert.deepEqual(entry?.changes.map((c) => c.path).sort(), ["slaTarget", "tags"]);
    assert.deepEqual(entry?.changes.find((c) => c.path === "slaTarget"), { path: "slaTarget", from: 99.9, to: 99.5 });
  } finally {
    await app.close();
  }
});

test("a file with a repeated service id, or a cadence the probe refuses, is refused before anything is written", async () => {
  const app = await runtime();
  try {
    const before = exportConfigYaml(app.db, silent);
    const twice = `services:\n  - {id: a, name: A, adapter: statuspage, baseUrl: "https://a.test"}\n  - {id: a, name: A2, adapter: statuspage, baseUrl: "https://b.test"}\n`;
    assert.throws(() => importConfigYaml(app.db, twice, silent), /defines the service id "a" more than once/);
    const fastPage = `services:\n  - {id: p, name: P, adapter: statuspage, baseUrl: "https://a.test", intervalSeconds: 30}\n`;
    assert.throws(() => importConfigYaml(app.db, fastPage, silent), /service p: /);
    const both = `services:\n  - {id: p, name: P, adapter: http, baseUrl: "https://a.test", intervalSeconds: 30, intervalMinutes: 2}\n`;
    assert.throws(() => importConfigYaml(app.db, both, silent), /service p: /);
    assert.equal(exportConfigYaml(app.db, silent), before);
  } finally {
    await app.close();
  }
});
