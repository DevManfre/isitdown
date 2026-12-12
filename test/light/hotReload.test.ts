import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHotConfig, diffConfig, watchConfigFile } from "../../src/light/config/hotReload.ts";
import { inspectConfig } from "../../src/light/config/loadConfig.ts";
import type { Logger } from "../../src/core/logger.ts";

/** Roadmap 11.2: config.yml reloads on save or SIGHUP, and a broken edit keeps the old one. */

const service = (id: string): string => `
  - name: ${id.toUpperCase()}
    id: ${id}
    adapter: statuspage
    baseUrl: https://${id}.example.com
`;
const file = (interval: number, ...ids: string[]): string =>
  `pollIntervalMinutes: ${interval}\nservices:${ids.map(service).join("")}`;

async function configFile(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-hot-"));
  const path = join(dir, "config.yml");
  await writeFile(path, body, "utf8");
  return path;
}

interface Logged {
  level: string;
  msg: string;
  fields: Record<string, unknown> | undefined;
}

function recordingLogger(): { logger: Logger; logged: Logged[] } {
  const logged: Logged[] = [];
  const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => {
    logged.push({ level, msg, fields });
  };
  return { logger: { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") } as Logger, logged };
}

function hot(path: string) {
  const { logger, logged } = recordingLogger();
  let applied = 0;
  const config = createHotConfig({ path, env: {}, logger, apply: async () => void applied++ });
  return { config, logged, applied: () => applied };
}

test("the source reads the file on every load, so an edit applies on the next cycle at worst", async () => {
  const path = await configFile(file(3, "github"));
  const { config } = hot(path);
  assert.equal((await config.source.load()).polling.intervalMinutes, 3);
  await writeFile(path, file(9, "github"), "utf8");
  assert.equal((await config.source.load()).polling.intervalMinutes, 9);
});

test("a valid edit is applied at once, and the log says which providers and channels moved", async () => {
  const path = await configFile(file(3, "github", "stripe"));
  const { config, logged, applied } = hot(path);
  await config.source.load();

  await writeFile(path, file(3, "github", "slack"), "utf8");
  assert.equal(await config.reload("watch"), "applied");
  assert.equal(applied(), 1);
  const line = logged.find((entry) => entry.msg === "configuration reloaded");
  assert.deepEqual(line?.fields, {
    trigger: "watch",
    providersAdded: ["slack"],
    providersRemoved: ["stripe"],
    providersChanged: [],
    channelsChanged: [],
    otherChanged: false,
  });
});

test("an invalid edit is refused with line and field, and the previous configuration stays in use", async () => {
  const path = await configFile(file(3, "github"));
  const { config, logged, applied } = hot(path);
  await config.source.load();

  await writeFile(path, `pollIntervalMinutes: 3\nservices:\n  - name: GitHub\n    id: github\n    adapter: statuspage\n    baseUrl: not a url\n`, "utf8");
  assert.equal(await config.reload("signal"), "rejected");
  assert.equal(applied(), 0);
  const refusal = logged.find((entry) => entry.level === "error");
  assert.match(String((refusal?.fields?.["problems"] as string[])[0]), /services\.0\.baseUrl \(line 6\)/);

  // The cycle still runs, on what loaded last, and says so once rather than every cycle.
  const kept = await config.source.load();
  assert.equal(kept.services[0]?.baseUrl, "https://github.example.com");
  await config.source.load();
  assert.equal(logged.filter((entry) => entry.level === "error").length, 1);
});

test("a save that changes nothing runs no cycle", async () => {
  const path = await configFile(file(3, "github"));
  const { config, applied } = hot(path);
  await config.source.load();
  await writeFile(path, `# a comment\n${file(3, "github")}`, "utf8");
  assert.equal(await config.reload("watch"), "unchanged");
  assert.equal(applied(), 0);
});

test("the first load is still fatal: there is nothing to fall back on", async () => {
  const path = await configFile("services: nope\n");
  const { config } = hot(path);
  await assert.rejects(config.source.load(), /services/);
});

test("a YAML syntax error names its line", async () => {
  const path = await configFile("services:\n  - name: [unclosed\n");
  const { problems } = await inspectConfig(path, {});
  assert.match(problems[0] ?? "", /not valid YAML.*line \d+/s);
});

test("diffConfig flags a changed provider and a changed channel by id only", async () => {
  const before = await inspectConfig(await configFile(file(3, "github")), {});
  const after = await inspectConfig(
    await configFile(`${file(5, "github").replace("github.example.com", "status.github.example.com")}notifications:\n  webhook:\n    enabled: false\n`),
    {},
  );
  assert.ok(before.config && after.config);
  const diff = diffConfig(before.config, after.config);
  assert.deepEqual(diff.providersChanged, ["github"]);
  assert.deepEqual(diff.channelsChanged, ["webhook"]);
  assert.equal(diff.otherChanged, true);
});

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("the watcher fires once per save, whether the editor writes in place or renames over the file", async () => {
  const path = await configFile(file(3, "github"));
  let calls = 0;
  const stop = watchConfigFile(path, () => void calls++, 50);
  try {
    await writeFile(path, file(4, "github"), "utf8");
    await waitFor(() => calls === 1);

    const temp = `${path}.swp`;
    await writeFile(temp, file(5, "github"), "utf8");
    await rename(temp, path);
    await waitFor(() => calls === 2);

    // The file watcher was re-attached to the new inode: an in-place write still counts.
    await writeFile(path, file(6, "github"), "utf8");
    await waitFor(() => calls === 3);
  } finally {
    stop();
  }
});
