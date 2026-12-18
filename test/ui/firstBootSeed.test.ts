import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import { listChannels } from "../../src/ui/dbChannels.ts";

const silent = createLogger("error", () => {});

const SEED = `
pollIntervalMinutes: 4
services:
  - id: github
    name: GitHub
    adapter: statuspage
    baseUrl: https://www.githubstatus.com
  - id: anthropic
    name: Anthropic
    adapter: statuspage
    baseUrl: https://status.claude.com
notifications:
  telegram:
    enabled: true
    botToken: \${TG_TOKEN}
    chatId: \${TG_CHAT}
`;

async function workdir(seed?: string): Promise<{ dbPath: string; seedPath: string }> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-seed-"));
  const seedPath = join(dir, "seed.yml");
  if (seed !== undefined) await writeFile(seedPath, seed);
  return { dbPath: join(dir, "isitdown.db"), seedPath };
}

const boot = (dbPath: string, env: NodeJS.ProcessEnv) =>
  buildUiRuntime({ dbPath, env, logger: silent, seedProviders: false });

const fleet = (runtime: Awaited<ReturnType<typeof boot>>): string[] =>
  runtime.listAllServices().map((service) => service.id).sort();

test("an empty database is seeded from SEED_CONFIG: providers, channel references, settings", async () => {
  const { dbPath, seedPath } = await workdir(SEED);
  const runtime = await boot(dbPath, { SEED_CONFIG: seedPath });
  try {
    assert.deepEqual(fleet(runtime), ["anthropic", "github"]);
    const telegram = listChannels(runtime.db).find((channel) => channel.id === "telegram");
    assert.equal(telegram?.enabled, true);
    // The variable's name, never a value: the secret stays in the environment.
    assert.deepEqual(telegram?.config, { botTokenEnv: "TG_TOKEN", chatIdEnv: "TG_CHAT" });
    const poll = runtime.db.prepare("SELECT value FROM settings WHERE key = 'pollIntervalMinutes'").get() as {
      value: string;
    };
    assert.equal(poll.value, "4");
  } finally {
    await runtime.close();
  }
});

test("a second boot changes nothing, even after the operator edits the fleet", async () => {
  const { dbPath, seedPath } = await workdir(SEED);
  const env = { SEED_CONFIG: seedPath };
  const first = await boot(dbPath, env);
  first.db.prepare("DELETE FROM services").run();
  await first.close();

  const second = await boot(dbPath, env);
  try {
    assert.deepEqual(fleet(second), [], "the database is the source of truth after the first boot");
  } finally {
    await second.close();
  }
});

test("a database that already holds providers is never seeded", async () => {
  const { dbPath, seedPath } = await workdir(SEED);
  const before = await boot(dbPath, { SEED_PROVIDERS: "cloudflare" });
  await before.close();
  const after = await boot(dbPath, { SEED_CONFIG: seedPath });
  try {
    assert.deepEqual(fleet(after), ["cloudflare"]);
  } finally {
    await after.close();
  }
});

test("an installation that predates seeding keeps its fleet when SEED_* is added later", async () => {
  const { dbPath, seedPath } = await workdir(SEED);
  const before = await buildUiRuntime({ dbPath, env: {}, logger: silent });
  const fleetBefore = fleet(before);
  await before.close();
  assert.ok(fleetBefore.length > 0);

  const after = await boot(dbPath, { SEED_CONFIG: seedPath });
  try {
    assert.deepEqual(fleet(after), fleetBefore);
    const marker = after.db.prepare("SELECT value FROM settings WHERE key = 'seededFrom'").get() as { value: string };
    assert.equal(marker.value, "existing", "decided once, so a later empty fleet is not seeded either");
  } finally {
    await after.close();
  }
});

test("SEED_PROVIDERS seeds catalog ids instead of the starter providers", async () => {
  const { dbPath } = await workdir();
  const runtime = await buildUiRuntime({ dbPath, env: { SEED_PROVIDERS: " anthropic,cloudflare " }, logger: silent });
  try {
    assert.deepEqual(fleet(runtime), ["anthropic", "cloudflare"]);
  } finally {
    await runtime.close();
  }
});

test("an invalid seed stops the boot with a readable error and writes nothing", async () => {
  const cases: [string, NodeJS.ProcessEnv | ((seedPath: string) => NodeJS.ProcessEnv), RegExp][] = [
    ["unknown catalog id", { SEED_PROVIDERS: "github,nope" }, /SEED_PROVIDERS: not in the provider catalog: nope/],
    ["missing file", { SEED_CONFIG: "/nowhere/seed.yml" }, /SEED_CONFIG: \/nowhere\/seed\.yml was not found/],
    ["both set", (seedPath) => ({ SEED_CONFIG: seedPath, SEED_PROVIDERS: "github" }), /both set/],
  ];
  for (const [name, env, message] of cases) {
    const { dbPath, seedPath } = await workdir(SEED);
    await assert.rejects(boot(dbPath, typeof env === "function" ? env(seedPath) : env), message, name);
  }

  const literal = SEED.replace(`\${TG_TOKEN}`, "123:abc");
  const { dbPath, seedPath } = await workdir(literal);
  await assert.rejects(boot(dbPath, { SEED_CONFIG: seedPath }), /SEED_CONFIG .*telegram\.botToken must be an environment reference/);
  // Nothing half-written: the next boot, with the file fixed, still seeds.
  await writeFile(seedPath, SEED);
  const runtime = await boot(dbPath, { SEED_CONFIG: seedPath });
  try {
    assert.deepEqual(fleet(runtime), ["anthropic", "github"]);
  } finally {
    await runtime.close();
  }
});
