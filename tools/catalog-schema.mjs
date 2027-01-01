#!/usr/bin/env node
/**
 * Writes the published catalog's JSON Schema (roadmap 14.6) from its zod
 * definition in `src/adapters/catalog.ts`. Run it after changing that file;
 * `test/tools/catalogSchema.test.ts` fails while the two differ. The catalog
 * job copies the result into the standalone repository beside the data.
 *
 *   node tools/catalog-schema.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { catalogFileSchema } from "../src/adapters/catalog.ts";

export const CATALOG_SCHEMA_PATH = "schema/catalog.schema.json";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

export function catalogJsonSchema() {
  // Extra keys stay open (`io: "input"`): a field added later must not turn
  // every copy of this schema a consumer already vendored into a rejection.
  const { $schema, ...schema } = z.toJSONSchema(catalogFileSchema, { target: "draft-7", io: "input" });
  return {
    $schema,
    $id: "https://raw.githubusercontent.com/DevManfre/status-page-catalog/main/catalog.schema.json",
    title: "Status page catalog",
    description: "Public status pages, and the software each one speaks.",
    ...schema,
  };
}

if (process.argv[1]?.endsWith("catalog-schema.mjs")) {
  writeFileSync(`${ROOT}${CATALOG_SCHEMA_PATH}`, `${JSON.stringify(catalogJsonSchema(), null, 2)}\n`);
  console.log(`wrote ${CATALOG_SCHEMA_PATH}`);
}
