import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { CATALOG } from "../adapters/catalog.ts";
import { serviceDefinitionSchema } from "../core/config.schema.ts";
import type { Logger } from "../core/logger.ts";
import { importConfigYaml } from "./configFile.ts";
import { savepoint } from "./db/open.ts";
import { insertService } from "./dbServices.ts";

/**
 * Providers and channels ready on the very first boot — roadmap 10.16.
 *
 * For a deploy nobody clicks through (Kubernetes without a config volume, an
 * automated install): `SEED_CONFIG` names a file in the Light edition's
 * `config.yml` schema, `SEED_PROVIDERS` a list of catalog ids. Either is read
 * once, into an empty database, and never again: from then on the database is
 * the source of truth, and the variable is only acknowledged in the log.
 *
 * The file goes through the dashboard's own import, so it is held to the same
 * rules — a credential must be a `${VARIABLE}` reference, which is stored as
 * the variable's name; the secret itself stays in the environment (or its
 * `_FILE`, roadmap 9.4).
 *
 * Anything wrong with what was asked for throws, which stops the boot: a
 * deploy that silently comes up with no providers is worse than one that
 * refuses to start and says why.
 */

/** Written once the seed decision is taken, so a later boot never re-seeds. */
export const SEEDED_KEY = "seededFrom";

/** Whether this boot asks for a seed — the starter providers then stay out of its way. */
export const seedRequested = (env: NodeJS.ProcessEnv): boolean =>
  (env["SEED_CONFIG"] ?? "") !== "" || (env["SEED_PROVIDERS"] ?? "") !== "";

export function seedFirstBoot(db: DatabaseSync, env: NodeJS.ProcessEnv, logger: Logger): void {
  const configPath = env["SEED_CONFIG"] ?? "";
  const providerList = env["SEED_PROVIDERS"] ?? "";
  if (configPath === "" && providerList === "") return;
  if (configPath !== "" && providerList !== "") {
    throw new Error("SEED_CONFIG and SEED_PROVIDERS are both set: set one — a seed file lists its providers itself");
  }
  const source = configPath !== "" ? "SEED_CONFIG" : "SEED_PROVIDERS";

  const seeded = db.prepare("SELECT value FROM settings WHERE key = ?").get(SEEDED_KEY) as { value: string } | undefined;
  if (seeded !== undefined) {
    logger.info(`${source} ignored: the database was seeded on its first boot and is the source of truth now`, {
      seededFrom: seeded.value,
    });
    return;
  }
  const [services] = db.prepare("SELECT COUNT(*) AS n FROM services").all() as { n: number }[];
  if ((services?.n ?? 0) > 0) {
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(SEEDED_KEY, "existing");
    logger.info(`${source} ignored: the database already holds providers, and it is the source of truth`);
    return;
  }

  savepoint(db, "first_boot_seed", () => {
    if (configPath !== "") seedFromFile(db, configPath, logger);
    else seedFromCatalog(db, providerList, logger);
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(SEEDED_KEY, source);
  });
  logger.info(`seeded from ${source}; it will not be read again — the dashboard is the source of truth from now on`);
}

function seedFromFile(db: DatabaseSync, path: string, logger: Logger): void {
  let yaml: string;
  try {
    yaml = readFileSync(path, "utf8");
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "was not found" : "could not be read";
    throw new Error(`SEED_CONFIG: ${path} ${reason} — mount it, or unset SEED_CONFIG`, { cause: error });
  }
  try {
    importConfigYaml(db, yaml, logger);
  } catch (error) {
    throw new Error(`SEED_CONFIG ${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

function seedFromCatalog(db: DatabaseSync, list: string, logger: Logger): void {
  const ids = [...new Set(list.split(",").map((id) => id.trim()).filter((id) => id !== ""))];
  const entries = ids.map((id) => CATALOG.find((entry) => entry.id === id));
  const unknown = ids.filter((_, index) => entries[index] === undefined);
  if (unknown.length > 0) {
    throw new Error(
      `SEED_PROVIDERS: not in the provider catalog: ${unknown.join(", ")} — GET /config/catalog lists the ids`,
    );
  }
  for (const entry of entries) {
    if (entry === undefined) continue;
    insertService(
      db,
      serviceDefinitionSchema.parse({ id: entry.id, name: entry.name, adapter: entry.adapter, baseUrl: entry.baseUrl }),
    );
  }
  logger.info("providers seeded", { providers: ids.length });
}
