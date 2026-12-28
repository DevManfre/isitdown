import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bumpTemplates } from "../../tools/bump-templates.mjs";

// The real templates: a pattern that no longer matches one of them has to fail
// here, not after the next release.
const read = (file: string): string => readFileSync(new URL(`../../deploy/${file}`, import.meta.url), "utf8");
const release = { version: "99.1.2", digest: `sha256:${"ab".repeat(32)}` };

test("every pinned template moves to the new version, and no old one is left behind", () => {
  const changed = bumpTemplates(read, release);

  assert.deepEqual([...changed.keys()].sort(), [
    "caprover/isitdown.yml",
    "casaos/docker-compose.yml",
    "dokploy/isitdown/docker-compose.yml",
    "dokploy/isitdown/meta.json",
    "truenas/isitdown/app.yaml",
    "truenas/isitdown/ix_values.yaml",
    "umbrel/isitdown/docker-compose.yml",
    "umbrel/isitdown/umbrel-app.yml",
  ]);
  const old = /^version: "(.+)"$/m.exec(read("umbrel/isitdown/umbrel-app.yml"))?.[1] ?? "";
  assert.notEqual(old, "");
  for (const [file, text] of changed) {
    assert.ok(text.includes(release.version), `${file} names the new version`);
    assert.ok(!text.includes(old), `${file} still names ${old}`);
  }
});

test("Umbrel and TrueNAS pin the digest together with the tag", () => {
  const changed = bumpTemplates(read, release);
  for (const file of ["umbrel/isitdown/docker-compose.yml", "truenas/isitdown/ix_values.yaml"]) {
    assert.ok(changed.get(file)?.includes(`ui-v99.1.2@${release.digest}`), file);
  }
});

test("the TrueNAS template's own version goes up by one patch, once per release", () => {
  const patchOf = (text: string): number => Number(/^version: \d+\.\d+\.(\d+)$/m.exec(text)?.[1]);
  const file = "truenas/isitdown/app.yaml";
  const changed = bumpTemplates(read, release);
  assert.equal(patchOf(changed.get(file) ?? ""), patchOf(read(file)) + 1);

  const again = bumpTemplates((name) => changed.get(name) ?? read(name), release);
  assert.equal(again.size, 0, "a second run changes nothing");
});

test("a template that lost its pin, or a malformed digest, stops the bump", () => {
  assert.throws(
    () => bumpTemplates((file) => (file.startsWith("caprover/") ? "services: {}\n" : read(file)), release),
    /caprover\/isitdown\.yml: expected one match/,
  );
  assert.throws(() => bumpTemplates(read, { ...release, digest: "" }), /not a digest/);
});
