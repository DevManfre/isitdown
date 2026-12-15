#!/usr/bin/env node
/**
 * Writes the JSON Schema of the Light edition's `config.yml` (roadmap 11.5)
 * from its zod definition in `src/light/config/schema.ts`. Run it after
 * changing that file or a shared schema it reuses;
 * `test/tools/configSchema.test.ts` fails while the committed file and the
 * generated one differ.
 *
 *   node tools/config-schema.mjs
 *
 * The conversion is zod's own `z.toJSONSchema` — it runs here, in tools/,
 * never in src/: the running edition validates with zod and has no use for
 * the JSON form.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fileConfigSchema } from "../src/light/config/schema.ts";

export const CONFIG_SCHEMA_PATH = "schema/config.schema.json";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Draft-07 rather than 2020-12: it is the draft every editor's YAML support
 * reads fully, and nothing here needs a later one. Inlined (zod's default for
 * a reused schema) so a tooltip shows the field itself, not a pointer to a
 * definition; transforms are described by what the file may contain (`io:
 * "input"`), which is what an editor checks.
 */
export function configJsonSchema() {
  const schema = z.toJSONSchema(fileConfigSchema, {
    target: "draft-7",
    io: "input",
    // The loader strips an unknown key rather than refusing it, so zod's
    // input form leaves extra keys open; closing them is what lets an editor
    // flag a misspelt key, which the loader would otherwise drop in silence.
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === "object" && jsonSchema.additionalProperties === undefined) {
        jsonSchema.additionalProperties = false;
      }
    },
  });
  return {
    $schema: schema.$schema,
    $id: `https://raw.githubusercontent.com/DevManfre/isitdown/main/${CONFIG_SCHEMA_PATH}`,
    title: "IsItDown config.yml",
    description:
      `The Light edition's configuration file. Secrets go in the environment and are referenced as \${VAR}.`,
    ...Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema")),
  };
}

if (process.argv[1]?.endsWith("config-schema.mjs")) {
  writeFileSync(`${ROOT}${CONFIG_SCHEMA_PATH}`, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
  console.log(`wrote ${CONFIG_SCHEMA_PATH}`);
}
