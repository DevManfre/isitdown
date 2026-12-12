import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspectConfig, loadConfig } from "../../src/light/config/loadConfig.ts";

/** A config folder: `config.yml` plus whatever fragments the test names. */
async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "isitdown-include-"));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), body, "utf8");
  }
  return join(dir, "config.yml");
}

const service = (id: string): string => `  - name: ${id}
    id: ${id}
    adapter: statuspage
    baseUrl: https://${id}.example.com
`;

const ENV = { WEBHOOK_URL: "https://hooks.example.com/x" };

async function problemsOf(path: string): Promise<string[]> {
  return (await inspectConfig(path, ENV)).problems;
}

test("fragments merge: lists concatenate in order, mappings merge, settings land", async () => {
  const path = await folder({
    "config.yml": `include: ["providers/*.yml", "channels.yml"]
pollIntervalMinutes: 5
services:
${service("github")}`,
    "providers/b.yml": `services:\n${service("cloudflare")}`,
    "providers/a.yml": `services:\n${service("anthropic")}`,
    "channels.yml": `notifications:
  webhook:
    enabled: true
    url: "\${WEBHOOK_URL}"
locale: it
`,
  });
  const config = await loadConfig(path, ENV);
  // Main file first, then each pattern's matches in file-name order.
  assert.deepEqual(config.services.map((entry) => entry.id), ["github", "anthropic", "cloudflare"]);
  assert.equal(config.polling.intervalMinutes, 5);
  assert.equal(config.locale, "it");
  assert.equal(config.channels.find((channel) => channel.id === "webhook")?.settings["url"], ENV.WEBHOOK_URL);
});

test("the same provider id in two files is refused, naming both", async () => {
  const path = await folder({
    "config.yml": `include: ["more.yml"]\nservices:\n${service("github")}`,
    "more.yml": `services:\n${service("github")}`,
  });
  const problems = await problemsOf(path);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /services id "github" is in both .*config\.yml and more\.yml/);
});

test("the same channel or the same setting in two files is refused, naming both", async () => {
  const path = await folder({
    "config.yml": `include: ["a.yml", "b.yml"]
pollIntervalMinutes: 5
services:
${service("github")}`,
    "a.yml": `notifications:\n  webhook:\n    enabled: false\n    url: x\n`,
    "b.yml": `pollIntervalMinutes: 3\nnotifications:\n  webhook:\n    enabled: false\n    url: y\n`,
  });
  const problems = await problemsOf(path);
  assert.ok(problems.some((problem) => /pollIntervalMinutes is set in both .*config\.yml and b\.yml/.test(problem)), problems.join("\n"));
  assert.ok(problems.some((problem) => /notifications\.webhook is set in both a\.yml and b\.yml/.test(problem)), problems.join("\n"));
});

test("a pattern that matches nothing is refused rather than shrinking the fleet", async () => {
  const path = await folder({
    "config.yml": `include: ["providers/*.yml"]\nservices:\n${service("github")}`,
  });
  assert.deepEqual(await problemsOf(path), [`config file ${path}: include "providers/*.yml" matches no file`]);
});

test("an invalid fragment is reported with its own name and line", async () => {
  const path = await folder({
    "config.yml": `include: ["providers/*.yml"]\nservices:\n${service("github")}`,
    "providers/bad.yml": `services:
  - name: Broken
    id: broken
    adapter: statuspage
    baseUrl: not a url
`,
  });
  const [problem] = await problemsOf(path);
  // Index 0 of the fragment, not index 1 of the merged list.
  assert.match(problem ?? "", /services\.1\.baseUrl \(in providers\/bad\.yml, line 5\)/);
});

test("a fragment that is not YAML, or not a mapping, is named", async () => {
  const broken = await folder({
    "config.yml": `include: ["x.yml"]\nservices:\n${service("github")}`,
    "x.yml": "services: [unclosed\n",
  });
  assert.match((await problemsOf(broken))[0] ?? "", /config fragment x\.yml is not valid YAML/);

  const list = await folder({
    "config.yml": `include: ["x.yml"]\nservices:\n${service("github")}`,
    "x.yml": "- just\n- a list\n",
  });
  assert.match((await problemsOf(list))[0] ?? "", /config fragment x\.yml must be a mapping/);
});

test("includes go one level deep", async () => {
  const path = await folder({
    "config.yml": `include: ["a.yml"]\nservices:\n${service("github")}`,
    "a.yml": `include: ["b.yml"]\n`,
    "b.yml": `locale: it\n`,
  });
  assert.match((await problemsOf(path))[0] ?? "", /config fragment a\.yml has an include of its own/);
});

test("an include outside the config folder is refused: .., absolute, or a symlink out", async () => {
  const outside = await mkdtemp(join(tmpdir(), "isitdown-outside-"));
  await writeFile(join(outside, "x.yml"), `locale: it\n`, "utf8");

  for (const pattern of ["../x.yml", join(outside, "x.yml"), "providers/../../x.yml"]) {
    const path = await folder({ "config.yml": `include: ["${pattern}"]\nservices:\n${service("github")}` });
    assert.match((await problemsOf(path))[0] ?? "", /reaches outside/, pattern);
  }

  const path = await folder({ "config.yml": `include: ["link.yml"]\nservices:\n${service("github")}` });
  await symlink(join(outside, "x.yml"), join(dirname(path), "link.yml"));
  assert.match((await problemsOf(path))[0] ?? "", /include "link\.yml" reaches outside/);
});

test("a pattern that also matches config.yml itself merges it once, and an empty fragment is fine", async () => {
  const path = await folder({
    "config.yml": `include: ["*.yml"]\nservices:\n${service("github")}`,
    "empty.yml": "",
  });
  const config = await loadConfig(path, ENV);
  assert.deepEqual(config.services.map((entry) => entry.id), ["github"]);
});

test("include must be a list of patterns", async () => {
  const path = await folder({ "config.yml": `include: providers/*.yml\nservices:\n${service("github")}` });
  assert.match((await problemsOf(path))[0] ?? "", /include must be a list of file patterns/);
});

test("a file with no include reads exactly as before", async () => {
  const path = await folder({ "config.yml": `services:\n${service("github")}` });
  assert.deepEqual((await loadConfig(path, ENV)).services.map((entry) => entry.id), ["github"]);
});
