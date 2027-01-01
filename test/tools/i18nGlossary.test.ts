import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { TERMS, glossaryCsv } from "../../tools/i18n-glossary.mjs";

const dir = new URL("../../src/ui/web/locales/", import.meta.url);
const load = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Record<string, string>;

test("every catalog can fill the glossary, one row per term", () => {
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
    const lines = glossaryCsv(load("en.json"), load(name)).trimEnd().split("\n");
    assert.equal(lines[0], "source,target");
    assert.equal(lines.length, TERMS.length + 1, name);
  }
});

test("the glossary names each English term once", () => {
  const en = load("en.json");
  assert.equal(new Set(TERMS.map((key: string) => en[key])).size, TERMS.length);
});

test("a comma or a quote in a term is escaped", () => {
  const source = Object.fromEntries(TERMS.map((key: string) => [key, "x"]));
  assert.ok(glossaryCsv(source, { ...source, [TERMS[0] as string]: 'a, "b"' }).includes('x,"a, ""b"""'));
});

test("a term no catalog has is refused rather than left blank", () => {
  assert.throws(() => glossaryCsv({}, {}), /not in the catalogs/);
});
