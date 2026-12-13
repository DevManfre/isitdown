import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkConfig } from "../../src/light/config/checkConfig.ts";

/**
 * The recipes' ready-made configs (roadmap 14.5) are copied by people who
 * never read the schema, so each one has to load exactly as written. They go
 * through `checkConfig` — the same offline gate `isitdown check` runs — with
 * every `${VAR}` they reference set to a stand-in, because a recipe's secrets
 * are the operator's and never part of the file.
 */
const RECIPES = join(import.meta.dirname, "..", "..", "examples", "recipes");

/** A stand-in each referenced variable resolves to; brokers want their own scheme. */
function standIn(name: string): string {
  return name.includes("MQTT_BROKER") ? "mqtt://broker.invalid:1883" : "https://example.invalid/stand-in";
}

const files = (await readdir(RECIPES)).filter((name) => name.endsWith(".yml")).sort();

test("there is a ready-made config for every recipe", () => {
  assert.deepEqual(files, ["agency.yml", "ai-developer.yml", "homelab.yml", "nextjs-vercel.yml", "small-team.yml"]);
});

for (const name of files) {
  test(`examples/recipes/${name} validates against the Light schema`, async () => {
    const path = join(RECIPES, name);
    const text = await readFile(path, "utf8");
    const env: NodeJS.ProcessEnv = {};
    for (const [, variable] of text.matchAll(/\$\{([A-Z0-9_]+)\}/g)) env[variable!] = standIn(variable!);

    const report = await checkConfig({ path, env });
    const errors = report.findings.filter((finding) => finding.level === "error").map((finding) => finding.message);
    assert.deepEqual(errors, []);
    assert.equal(report.ok, true);
    assert.ok(report.enabledChannels.length > 0, "a recipe switches on at least one channel");
  });

  test(`examples/recipes/${name} writes no secret literally`, async () => {
    const text = await readFile(join(RECIPES, name), "utf8");
    for (const key of ["botToken", "webhookUrl", "routingKey", "password", "token", "url"]) {
      for (const [line] of text.matchAll(new RegExp(`^\\s*${key}:.*$`, "gm"))) {
        assert.match(line, /\$\{[A-Z0-9_]+\}/, `${name}: "${line.trim()}" must reference an environment variable`);
      }
    }
  });
}
