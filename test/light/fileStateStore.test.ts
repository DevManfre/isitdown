import { test } from "node:test";
import assert from "node:assert/strict";
import fsPromises, { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileStateStore } from "../../src/light/fileStateStore.ts";
import { runStateStoreContract } from "../core/stateStore.contract.ts";

async function tempPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-file-"));
  return join(dir, "state.json");
}

runStateStoreContract("fileStateStore", async () => {
  const path = await tempPath();
  return {
    store: await createFileStateStore(path),
    reopen: () => createFileStateStore(path),
  };
});

test("a missing file is an empty store rather than an error", async () => {
  const store = await createFileStateStore(await tempPath());
  assert.equal((await store.getState("github")).last, null);
  await store.close();
});

test("the parent directory is created when it does not exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-file-"));
  const path = join(dir, "nested", "deeper", "state.json");
  const store = await createFileStateStore(path);
  await store.recordFailure("github");
  await store.close();
  assert.match(await readFile(path, "utf8"), /github/);
});

test("no temporary file is left behind after a write", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  await store.recordFailure("github");
  await store.close();
  const entries = await readdir(join(path, ".."));
  assert.deepEqual(entries, ["state.json"]);
});

test("the file is human-readable JSON carrying its version", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  await store.saveStatus({
    provider: "github",
    overallStatus: "degraded",
    activeIncidents: [],
    components: [],
    fetchedAt: "2026-08-19T14:05:00.000Z",
  });
  await store.close();
  const parsed = JSON.parse(await readFile(path, "utf8")) as { version: number; providers: unknown };
  assert.equal(parsed.version, 1);
  assert.ok(parsed.providers);
});

test("a file from an unknown future version is fatal rather than silently reset", async () => {
  const path = await tempPath();
  await writeFile(path, JSON.stringify({ version: 99, providers: {} }));
  await assert.rejects(createFileStateStore(path), /version/);
});

test("a structurally broken file is fatal rather than silently reset", async () => {
  const path = await tempPath();
  await writeFile(path, JSON.stringify({ version: 1, providers: { github: { last: "nope" } } }));
  await assert.rejects(createFileStateStore(path), /state file/);
});

test("unparseable JSON is fatal and names the file", async () => {
  const path = await tempPath();
  await writeFile(path, "{not json");
  await assert.rejects(createFileStateStore(path), new RegExp(path.replace(/[/\\]/g, "."))); 
});

test("concurrent mutations from a whole poll cycle all land and leave no temp file", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  const providers = ["github", "cloudflare", "anthropic", "npm", "aws"];

  await Promise.all(
    providers.map((provider, index) =>
      index % 2 === 0
        ? store.saveStatus({
            provider,
            overallStatus: "degraded",
            activeIncidents: [],
            components: [],
            fetchedAt: "2026-08-19T14:05:00.000Z",
          })
        : store.recordFailure(provider),
    ),
  );
  await store.close();

  const parsed = JSON.parse(await readFile(path, "utf8")) as {
    providers: Record<string, { last: unknown; failureCount: number }>;
  };
  assert.deepEqual(Object.keys(parsed.providers).sort(), [...providers].sort());
  assert.ok(parsed.providers["github"]?.last, "an even provider kept its saved status");
  assert.equal(parsed.providers["cloudflare"]?.failureCount, 1);
  assert.deepEqual(await readdir(join(path, "..")), ["state.json"]);
});

test("a whole cycle's mutations reach the disk in one write, at the flush", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  const providers = Array.from({ length: 50 }, (_, index) => `provider-${index}`);

  // Count renames onto the state file: each one is a full rewrite. Patching the
  // builtin's default object and syncing pushes the spy into the named import
  // the store holds.
  const renames: string[] = [];
  const original = fsPromises.rename;
  fsPromises.rename = async (from, to) => {
    renames.push(String(to));
    return original(from, to);
  };
  syncBuiltinESMExports();
  try {
    await Promise.all(
      providers.map(async (provider) => {
        const status = {
          provider,
          overallStatus: "operational" as const,
          activeIncidents: [],
          components: [],
          fetchedAt: "2026-12-06T10:00:00.000Z",
        };
        await store.saveStatus(status);
        await store.saveNotifyState(provider, status, null);
        await store.clearFailures(provider);
        await store.setFreshness(provider, {
          fingerprint: "f",
          since: status.fetchedAt,
          changes: 0,
          longestStillMs: 0,
          components: 0,
          peakComponents: 0,
          shrunkSince: null,
        });
        await store.saveRef("telegram", provider, "inc-1", "42");
      }),
    );
    assert.deepEqual(renames, [], "a mutation alone never rewrites the file");
    await assert.rejects(readFile(path, "utf8"), { code: "ENOENT" });

    await store.flush();
    assert.deepEqual(renames, [path], "the flush writes the file exactly once");

    await store.flush();
    assert.equal(renames.length, 1, "a flush with nothing new to say writes nothing");
  } finally {
    fsPromises.rename = original;
    syncBuiltinESMExports();
  }

  const parsed = JSON.parse(await readFile(path, "utf8")) as { providers: Record<string, unknown> };
  assert.equal(Object.keys(parsed.providers).length, providers.length);
  await store.close();
});

test("close writes what the last flush has not", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  await store.recordFailure("github");
  await store.close();
  const reopened = await createFileStateStore(path);
  assert.equal((await reopened.getState("github")).failureCount, 1);
  await reopened.close();
});

test("a failed flush keeps the changes for the next one", async () => {
  const path = await tempPath();
  const store = await createFileStateStore(path);
  await store.recordFailure("github");

  const original = fsPromises.rename;
  fsPromises.rename = async () => {
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(store.flush(), /disk full/);
  } finally {
    fsPromises.rename = original;
    syncBuiltinESMExports();
  }

  await store.flush();
  const reopened = await createFileStateStore(path);
  assert.equal((await reopened.getState("github")).failureCount, 1);
  await reopened.close();
  await store.close();
});
