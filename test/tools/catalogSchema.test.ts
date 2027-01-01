import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { CATALOG_SCHEMA_PATH, catalogJsonSchema } from "../../tools/catalog-schema.mjs";

const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));

const committed = read(CATALOG_SCHEMA_PATH) as Record<string, unknown>;
const validate = new Ajv({ strict: false, allErrors: true, validateFormats: false }).compile(committed);

test("the committed schema is the one the zod definition generates (run node tools/catalog-schema.mjs)", () => {
  assert.deepEqual(committed, JSON.parse(JSON.stringify(catalogJsonSchema())));
});

test("the published catalog is valid against the schema published beside it", () => {
  assert.equal(validate(read("catalog/catalog.json")), true, JSON.stringify(validate.errors));
});

test("an entry without its adapter is refused, a field added later is not", () => {
  const entry = { id: "acme", name: "Acme", adapter: "statuspage", baseUrl: "https://status.acme.test" };
  const file = (one: object) => ({ generatedAt: "2026-12-28T13:41:58.571Z", entries: [one] });
  assert.equal(validate(file({ ...entry, adapter: undefined })), false);
  assert.equal(validate(file({ ...entry, country: "IT" })), true);
});
