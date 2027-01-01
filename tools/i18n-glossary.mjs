// Translation glossary — roadmap 14.10.
//
// The words a translator has to get the same way every time: the five states,
// the life of an incident, the nouns the product is built on. Weblate shows
// them beside each string once they are uploaded to its glossary component.
//
// The list holds catalog keys, not translations: the wording that ships is the
// wording the glossary suggests, so the two cannot drift apart. Re-run it and
// upload the files again after one of these terms is reworded.
//
// CLI: node tools/i18n-glossary.mjs [outDir]   (default dist/glossary)
//      one <lang>.csv per language, with the "source,target" header Weblate reads

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CATALOGS = "src/ui/web/locales";

/** Dashboard keys whose whole value is the term. */
export const TERMS = [
  "status.operational",
  "status.degraded",
  "status.partial-outage",
  "status.major-outage",
  "status.unknown",
  "incident.status.investigating",
  "incident.status.identified",
  "incident.status.monitoring",
  "incident.status.resolved",
  "incident.status.postmortem",
  "nav.incidents",
  "provider.maintenance.badge",
  "provider.muted.badge",
  "column.provider",
  "column.uptime",
  "history.stat.downtime",
  "words.component",
  "delivery.filter.channel",
  "field.quiet-hours",
];

const cell = (text) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/**
 * @param {Record<string, string>} source  en.json
 * @param {Record<string, string>} target  one translated catalog
 */
export function glossaryCsv(source, target) {
  const rows = TERMS.map((key) => {
    if (!(key in source) || !(key in target)) throw new Error(`glossary term "${key}" is not in the catalogs`);
    return `${cell(source[key])},${cell(target[key])}`;
  });
  return `${["source,target", ...rows].join("\n")}\n`;
}

function main(outDir = "dist/glossary") {
  const load = (name) => JSON.parse(readFileSync(join(CATALOGS, name), "utf8"));
  const source = load("en.json");
  const names = readdirSync(CATALOGS).filter((name) => name.endsWith(".json") && name !== "en.json");
  mkdirSync(outDir, { recursive: true });
  for (const name of names) writeFileSync(join(outDir, name.replace(".json", ".csv")), glossaryCsv(source, load(name)));
  console.log(`✓ ${TERMS.length} terms in ${names.length} languages → ${outDir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv[2]);
