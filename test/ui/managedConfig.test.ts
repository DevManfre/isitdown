import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../src/core/logger.ts";
import { serviceDefinitionSchema } from "../../src/core/config.schema.ts";
import { insertService } from "../../src/ui/dbServices.ts";
import { listAudit } from "../../src/ui/configAudit.ts";
import { createManagedConfig } from "../../src/ui/managedConfig.ts";
import { buildUiRuntime, type UiRuntime } from "../../src/ui/runtime.ts";
import { withServer } from "../helpers/localServer.ts";

/** Roadmap 7.14: the dashboard's configuration kept in step with a file. */

const silent = createLogger("error", () => {});

const service = (id: string, extra = ""): string =>
  `  - { id: ${id}, name: ${id}, adapter: statuspage, baseUrl: "https://${id}.example.com"${extra} }\n`;
const fleet = (...ids: string[]): string => `services:\n${ids.map((id) => service(id)).join("")}`;

async function workdir(yaml?: string): Promise<{ dir: string; file: string; dbPath: string }> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-managed-"));
  const file = join(dir, "config.yml");
  if (yaml !== undefined) await writeFile(file, yaml);
  return { dir, file, dbPath: join(dir, "isitdown.db") };
}

const boot = (dbPath: string, env: NodeJS.ProcessEnv): Promise<UiRuntime> =>
  buildUiRuntime({ dbPath, env, logger: silent, seedProviders: false });

const ids = (runtime: UiRuntime): string[] => runtime.listAllServices().map((entry) => entry.id).sort();

interface Api {
  runtime: UiRuntime;
  file: string;
  send(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
}

async function serve(t: TestContext, yaml: string, env: NodeJS.ProcessEnv = {}): Promise<Api> {
  const { file, dbPath } = await workdir(yaml);
  const runtime = await boot(dbPath, { CONFIG_SOURCE: file, ...env });
  // A restored or imported provider is backfilled in the background: never over the network here.
  runtime.backfill.backfillOne = async () => undefined as never;
  const server = createServer(runtime.app).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
  });
  const { port } = server.address() as AddressInfo;
  return {
    runtime,
    file,
    async send(method, path, body) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
  };
}

test("adding, changing and removing in the file reaches the database; a dashboard provider is untouched", async (t) => {
  const { runtime, file, send } = await serve(t, fleet("alpha", "beta"));
  assert.deepEqual(ids(runtime), ["alpha", "beta"]);
  assert.equal((await send("POST", "/config/services", { id: "mine", name: "Mine", adapter: "statuspage", baseUrl: "https://mine.example.com" })).status, 201);

  await writeFile(file, `services:\n${service("alpha", ", group: infra")}${service("gamma")}`);
  const { status, body } = await send("POST", "/config/reconcile");
  assert.equal(status, 200);
  assert.ok(body.changes >= 3);
  assert.deepEqual(ids(runtime), ["alpha", "gamma", "mine"]);
  assert.equal(runtime.listAllServices().find((entry) => entry.id === "alpha")?.group, "infra");
  assert.deepEqual(body.managed.services.sort(), ["alpha", "gamma"]);
  // Removed the restorable way, with its history.
  assert.deepEqual((await send("GET", "/config")).body.removed.map((entry: any) => entry.id), ["beta"]);
});

test("what the file stops saying about a provider is cleared, its adapter follows, mute and star stay", async (t) => {
  const { runtime, file, send } = await serve(
    t,
    `services:\n${service("alpha", ", group: infra, authority: observed, options: { a: b }")}`,
  );
  const until = "2099-01-01T00:00:00.000Z";
  assert.equal((await send("PATCH", "/config/services/alpha", { mutedUntil: until, favorite: true })).status, 200);
  await writeFile(file, `services:\n  - { id: alpha, name: alpha, adapter: instatus, baseUrl: "https://alpha.example.com" }\n`);
  assert.equal((await send("POST", "/config/reconcile")).status, 200);
  const alpha = runtime.listAllServices()[0]!;
  assert.equal(alpha.adapter, "instatus");
  assert.equal(alpha.group, undefined);
  assert.equal(alpha.authority, undefined);
  assert.equal(alpha.options, undefined);
  assert.equal(alpha.mutedUntil, until);
  assert.equal(alpha.favorite, true);
});

const FULL = `pollIntervalMinutes: 7
locale: en
${fleet("alpha")}notifications:
  telegram: { enabled: true, botToken: "\${TG}", chatId: "\${CHAT}", locale: it }
routing:
  - { provider: alpha, channels: [telegram] }
recipients:
  - { id: ann, name: Ann, channels: [telegram, webhook] }
delivery:
  quietHours: { enabled: true }
heartbeat: { url: "\${HC_URL}" }
`;

test("every write to something the file manages answers 409 naming it, and changes nothing", async (t) => {
  const { runtime, file, send } = await serve(t, FULL);
  const before = JSON.stringify((await send("GET", "/config/export")).body ?? runtime.listAllServices());
  for (const [method, path, body] of [
    ["PATCH", "/config/services/alpha", { name: "Other" }],
    ["PATCH", "/config/services/alpha", { name: "Other", mutedUntil: null }],
    ["PATCH", "/config/services", { ids: ["alpha"], addTags: ["x"] }],
    ["DELETE", "/config/services/alpha", undefined],
    ["DELETE", "/config/services/alpha/permanently", undefined],
    ["PATCH", "/config/channels/telegram", { enabled: false }],
    ["PUT", "/config/routing", { rules: [] }],
    ["PUT", "/config/recipients", { recipients: [] }],
    ["PATCH", "/config/settings", { intervalMinutes: 3 }],
    ["PATCH", "/config/settings", { delivery: { quietHours: { enabled: false } } }],
    ["PATCH", "/api/preferences", { uiLocale: "it" }],
  ] as const) {
    const answer = await send(method, path, body);
    assert.equal(answer.status, 409, `${method} ${path}`);
    assert.ok(answer.body.error.message.includes(`managed by ${file}`), answer.body.error.message);
  }
  assert.equal(JSON.stringify((await send("GET", "/config/export")).body ?? runtime.listAllServices()), before);
  assert.equal(runtime.listAllServices()[0]?.name, "alpha");
});

test("a whole-configuration import or snapshot restore is refused while a file is followed", async (t) => {
  const { send } = await serve(t, fleet("alpha"));
  assert.equal((await send("POST", "/config/import", { yaml: fleet("beta") })).status, 409);
  const snapshot = await send("POST", "/config/snapshots", { name: "now" });
  assert.equal((await send("POST", `/config/snapshots/${snapshot.body.id}/restore`)).status, 409);
});

test("what the file does not mention stays editable", async (t) => {
  const { send } = await serve(t, fleet("alpha"));
  assert.equal((await send("PATCH", "/config/settings", { intervalMinutes: 9 })).status, 200);
  assert.equal((await send("PATCH", "/config/channels/telegram", { locale: "it" })).status, 200);
  assert.equal((await send("PUT", "/config/routing", { rules: [] })).status, 200);
  assert.equal((await send("PATCH", "/config/services", { ids: ["alpha"], patch: { mutedUntil: null } })).status, 200);
});

test("a channel's language comes from the file, and a channel the file drops is switched off and released", async (t) => {
  const { file, send } = await serve(t, FULL);
  const telegram = async () => (await send("GET", "/config")).body.channels.find((entry: any) => entry.id === "telegram");
  assert.equal((await telegram()).locale, "it");
  await writeFile(file, fleet("alpha"));
  assert.equal((await send("POST", "/config/reconcile")).status, 200);
  assert.equal((await telegram()).enabled, false);
  assert.equal((await send("PATCH", "/config/channels/telegram", { enabled: true })).status, 200);
});

test("a file that stops being valid changes nothing, says why, and recovers", async (t) => {
  const { runtime, file, send } = await serve(t, fleet("alpha"));
  for (const [bad, expected] of [
    ["services: [", /not valid YAML/],
    ["services:\n  - { id: beta }\n", /services\.0/],
    [`${fleet("beta")}notifications:\n  telegram: { enabled: true, botToken: "123:literal" }\n`, /environment reference/],
    ["just text", /mapping/],
    [`include: ["providers/*.yml"]\n${fleet("beta")}`, /matches no file/],
  ] as const) {
    await writeFile(file, bad);
    const answer = await send("POST", "/config/reconcile");
    assert.equal(answer.status, 422);
    assert.match(answer.body.error.message, expected);
    assert.deepEqual(ids(runtime), ["alpha"]);
    assert.match((await send("GET", "/config")).body.managed.error, expected);
  }
  await writeFile(file, fleet("beta"));
  assert.equal((await send("POST", "/config/reconcile")).body.managed.error, null);
  assert.deepEqual(ids(runtime), ["beta"]);
});

test("a write that fails halfway is rolled back whole", async (t) => {
  const { runtime, file, send } = await serve(t, fleet("alpha"));
  // Two credentials on one variable: refused by the channel write, after the services were written.
  await writeFile(file, `${fleet("beta")}notifications:\n  telegram: { enabled: true, botToken: "\${SAME}", chatId: "\${SAME}" }\n`);
  assert.equal((await send("POST", "/config/reconcile")).status, 422);
  assert.deepEqual(ids(runtime), ["alpha"]);
});

test("the reconcile is in the configuration history as the file's doing, and cannot be reverted there", async (t) => {
  const { runtime, file, send } = await serve(t, fleet("alpha"));
  await writeFile(file, `services:\n${service("alpha", ", group: infra")}`);
  await send("POST", "/config/reconcile");
  const [entry, ...rest] = listAudit(runtime.db, { limit: 10, target: "alpha" });
  assert.equal(entry?.actor, "config file");
  assert.equal(entry?.field, "group");
  assert.equal(rest.filter((other) => other.field === "group").length, 0, "recorded once, not by the route's own audit too");
  assert.equal((await send("POST", `/config/history/${entry?.id}/revert`)).status, 409);
});

test("a dashboard provider the file names is adopted with its history, not duplicated", async () => {
  const { file, dbPath } = await workdir(fleet("alpha"));
  const first = await boot(dbPath, {});
  for (const id of ["alpha", "other"]) {
    insertService(first.db, serviceDefinitionSchema.parse({ id, name: "Mine", adapter: "statuspage", baseUrl: "https://x.example.com" }));
  }
  await first.close();
  const second = await boot(dbPath, { CONFIG_SOURCE: file });
  assert.deepEqual(ids(second), ["alpha", "other"]);
  assert.deepEqual(second.managed.describe()?.services, ["alpha"]);
  await second.close();
  // And without the variable everything is the dashboard's again.
  const third = await boot(dbPath, {});
  assert.equal(third.managed.describe(), null);
  assert.equal(third.managed.refusesService("alpha"), null);
  assert.deepEqual(ids(third), ["alpha", "other"]);
  await third.close();
});

test("first boot with no usable file stops; a later one keeps the last good configuration", async () => {
  const { file, dbPath } = await workdir();
  await assert.rejects(boot(dbPath, { CONFIG_SOURCE: file }), /CONFIG_SOURCE: .*was not found/);
  await writeFile(file, fleet("alpha"));
  await (await boot(dbPath, { CONFIG_SOURCE: file })).close();
  await writeFile(file, "services: [");
  const later = await boot(dbPath, { CONFIG_SOURCE: file });
  assert.deepEqual(ids(later), ["alpha"]);
  assert.match(later.managed.describe()?.error ?? "", /not valid YAML/);
  await later.close();
});

test("CONFIG_SOURCE with a seed is refused", async () => {
  const { file, dbPath } = await workdir(fleet("alpha"));
  for (const rival of [{ SEED_CONFIG: file }, { SEED_PROVIDERS: "github" }, { DEMO_SEED: "true" }]) {
    await assert.rejects(boot(dbPath, { CONFIG_SOURCE: file, ...rival }), /CONFIG_SOURCE is set together with/);
  }
});

test("fragments named by include are merged", async () => {
  const { dir, file, dbPath } = await workdir(`include: ["providers/*.yml"]\n${fleet("alpha")}`);
  await mkdir(join(dir, "providers"));
  await writeFile(join(dir, "providers", "team.yml"), fleet("beta"));
  const runtime = await boot(dbPath, { CONFIG_SOURCE: file });
  assert.deepEqual(ids(runtime), ["alpha", "beta"]);
  await runtime.close();
});

test("an address is read with the token, by ETag, and never shown with its query", async () => {
  let body = fleet("alpha");
  const seen: { authorization: string | undefined; etag: string | undefined }[] = [];
  await withServer(
    (req, res) => {
      seen.push({ authorization: req.headers.authorization, etag: req.headers["if-none-match"] });
      if (req.headers["if-none-match"] === `"${body.length}"`) return void res.writeHead(304).end();
      if (body === "") return void res.writeHead(500).end();
      res.writeHead(200, { etag: `"${body.length}"` }).end(body);
    },
    async (base) => {
      const { dbPath } = await workdir();
      const lines: string[] = [];
      const runtime = await buildUiRuntime({
        dbPath,
        env: { CONFIG_SOURCE: `${base}/raw/config.yml?token=s3cret`, CONFIG_SOURCE_TOKEN: "pat" },
        logger: createLogger("info", (line) => lines.push(line)),
        seedProviders: false,
      });
      assert.deepEqual(ids(runtime), ["alpha"]);
      assert.equal(runtime.managed.describe()?.source, `${base}/raw/config.yml`);
      assert.deepEqual(await runtime.managed.reconcile("interval"), { changes: 0 });
      assert.deepEqual(seen, [
        { authorization: "Bearer pat", etag: undefined },
        { authorization: "Bearer pat", etag: `"${body.length}"` },
      ]);
      const good = body;
      body = "";
      await assert.rejects(runtime.managed.reconcile("interval"), /HTTP 500/);
      assert.deepEqual(ids(runtime), ["alpha"]);
      body = `include: [a.yml]\n${good}`;
      await assert.rejects(runtime.managed.reconcile("interval"), /include works only for a mounted file/);
      body = good;
      await runtime.managed.reconcile("interval");
      assert.equal(runtime.managed.describe()?.error, null);
      assert.ok(lines.every((line) => !line.includes("s3cret") && !line.includes("pat\"")));
      await runtime.close();
    },
  );
});

test("a saved file is applied by the watcher, and an unchanged one is not written again", async (t) => {
  const { file, dbPath } = await workdir(fleet("alpha"));
  const runtime = await boot(dbPath, {});
  t.after(() => runtime.close());
  let applied: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => (applied = resolve));
  const managed = createManagedConfig({ db: runtime.db, env: { CONFIG_SOURCE: file }, logger: silent, onApplied: () => applied() });
  t.after(() => managed.stop());
  await managed.reconcile("boot");
  const at = managed.describe()?.appliedAt;
  await managed.reconcile("interval");
  assert.equal(managed.describe()?.appliedAt, at);
  managed.start();
  await writeFile(file, fleet("beta"));
  await reached;
  assert.deepEqual(ids(runtime), ["beta"]);
});
