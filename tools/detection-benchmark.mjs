// The detection benchmark — roadmap 14.7. How long after a provider publishes
// an incident does a poll first carry it, per adapter?
//
// The nightly canary reads each page once, so a delay taken from it would be
// the canary's own twenty-four hours. This watches instead: for a few hours it
// reads the whole bundled catalog through the real adapters at the default
// cadence, and records every incident that was published *while it watched* —
// declared by the page's own clock, first seen by ours. That is the figure the
// dashboard calls the detection delay (docs/how-it-works.md 7.8), and like
// there only a publication stamp counts, never a start time.
//
// .github/workflows/detection.yml runs `watch` daily and keeps each run's file
// as an artifact; weekly it folds the last 90 days into docs/detection.md.
//
// CLI: node tools/detection-benchmark.mjs watch --out <file.json> [--minutes 300] [--interval 3]
//      node tools/detection-benchmark.mjs render <dir of run files>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const TIMEOUT_MS = 10_000;
const CONCURRENCY = 24;
const MINUTE_MS = 60_000;
export const WINDOW_DAYS = 90;
const PAGES = { en: "docs/detection.md", it: "docs/detection.it.md" };
const BEGIN = "<!-- detection:begin -->";
const END = "<!-- detection:end -->";

/**
 * @typedef {{ provider: string, adapter: string, incident: string, declaredAt: string, seenAt: string }} Observation
 * @typedef {{
 *   startedAt: string, endedAt: string, intervalMinutes: number,
 *   providers: Record<string, number>, reads: number, failedReads: number,
 *   observations: Observation[], unstamped: Record<string, number>,
 * }} Run
 */

/**
 * Folds successive reads into observations.
 *
 * An incident already open on a provider's first good read is never measured:
 * nobody was watching when it was published. Neither is one whose publication
 * stamp is older than that read — an old incident reopened today would
 * otherwise count as detected days late.
 */
export function createTracker() {
  /** @type {Map<string, { since: number, seen: Set<string> }>} */
  const known = new Map();
  /** @type {Observation[]} */
  const observations = [];
  /** @type {Record<string, number>} */
  const unstamped = {};
  return {
    observations,
    unstamped,
    /**
     * @param {{ id: string, adapter: string }} entry
     * @param {{ id: string, createdAt?: string | undefined }[]} incidents
     * @param {Date} at when the read finished
     */
    record(entry, incidents, at) {
      const before = known.get(entry.id);
      if (before === undefined) {
        known.set(entry.id, { since: at.getTime(), seen: new Set(incidents.map((incident) => incident.id)) });
        return;
      }
      for (const incident of incidents) {
        if (before.seen.has(incident.id)) continue;
        before.seen.add(incident.id);
        const declared = incident.createdAt === undefined ? Number.NaN : Date.parse(incident.createdAt);
        if (Number.isNaN(declared)) {
          unstamped[entry.adapter] = (unstamped[entry.adapter] ?? 0) + 1;
        } else if (declared >= before.since) {
          observations.push({
            provider: entry.id,
            adapter: entry.adapter,
            incident: incident.id,
            declaredAt: new Date(declared).toISOString(),
            seenAt: at.toISOString(),
          });
        }
      }
    },
  };
}

/** Median of a non-empty ascending list. */
const medianOf = (sorted) => {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * One row per adapter the catalog uses, over the runs that started inside the
 * window ending at `now`. Overlapping runs seeing one incident count it once,
 * by the earliest sighting. A delay is clamped at zero, as the product does: a
 * provider's clock running ahead of ours is not a negative delay.
 *
 * @param {Run[]} runs
 * @param {Date} now
 */
export function summarise(runs, now) {
  const since = now.getTime() - WINDOW_DAYS * 24 * 60 * MINUTE_MS;
  const inside = runs
    .filter((run) => Date.parse(run.startedAt) >= since)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  /** @type {Map<string, { adapter: string, minutes: number }>} */
  const incidents = new Map();
  /** @type {Map<string, { providers: number, unstamped: number }>} */
  const adapters = new Map();
  let minutes = 0;
  for (const run of inside) {
    minutes += (Date.parse(run.endedAt) - Date.parse(run.startedAt)) / MINUTE_MS;
    for (const [adapter, providers] of Object.entries(run.providers)) {
      const row = adapters.get(adapter) ?? { providers: 0, unstamped: 0 };
      // The latest run's count: the catalog grows, and a sum would be nonsense.
      adapters.set(adapter, { providers, unstamped: row.unstamped + (run.unstamped[adapter] ?? 0) });
    }
    for (const seen of run.observations) {
      const delay = Math.max(0, Date.parse(seen.seenAt) - Date.parse(seen.declaredAt)) / MINUTE_MS;
      const key = `${seen.provider} ${seen.incident}`;
      const before = incidents.get(key);
      if (before === undefined || delay < before.minutes) incidents.set(key, { adapter: seen.adapter, minutes: delay });
    }
  }
  const rows = [...adapters].map(([adapter, { providers, unstamped }]) => {
    const delays = [...incidents.values()]
      .filter((incident) => incident.adapter === adapter)
      .map((incident) => incident.minutes)
      .sort((a, b) => a - b);
    return {
      adapter,
      providers,
      unstamped,
      measured: delays.length,
      median: delays.length === 0 ? null : medianOf(delays),
      worst: delays.at(-1) ?? null,
    };
  });
  rows.sort((a, b) => b.measured - a.measured || b.providers - a.providers || a.adapter.localeCompare(b.adapter));
  return {
    from: inside[0]?.startedAt.slice(0, 10) ?? null,
    to: inside.at(-1)?.endedAt.slice(0, 10) ?? null,
    runs: inside.length,
    hours: minutes / 60,
    reads: inside.reduce((sum, run) => sum + run.reads, 0),
    failedReads: inside.reduce((sum, run) => sum + run.failedReads, 0),
    rows,
  };
}

/** The generated half of each page; the prose around it is written by hand. */
const WORDS = {
  en: {
    locale: "en",
    intro: (s, n) =>
      `**Updated ${s.to}.** ${n(s.hours, 1)} hours watched in ${n(s.runs)} run(s) since ${s.from}; ` +
      `${n(s.reads)} reads, ${n(s.failedReads)} of them failed.`,
    head: ["Adapter", "Pages watched", "Incidents measured", "Median delay", "Worst case", "Note"],
    unstamped: (count) => `no publication time on ${count} new incident(s)`,
    none: "no new incident while watching",
  },
  it: {
    locale: "it",
    intro: (s, n) =>
      `**Aggiornato il ${s.to}.** ${n(s.hours, 1)} ore di osservazione in ${n(s.runs)} sessioni dal ${s.from}; ` +
      `${n(s.reads)} letture, di cui ${n(s.failedReads)} fallite.`,
    head: ["Adapter", "Pagine osservate", "Incidenti misurati", "Ritardo mediano", "Caso peggiore", "Nota"],
    unstamped: (count) => `nessun orario di pubblicazione su ${count} nuovi incidenti`,
    none: "nessun nuovo incidente durante l'osservazione",
  },
};

/** @param {ReturnType<typeof summarise>} summary @param {"en" | "it"} language */
export function renderTable(summary, language) {
  const words = WORDS[language];
  const number = (value, digits = 0) =>
    value.toLocaleString(words.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const delay = (value) => (value === null ? "—" : `${number(value, 1)} min`);
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return [
    words.intro(summary, number),
    "",
    line(words.head),
    "|---|---:|---:|---:|---:|---|",
    ...summary.rows.map((row) => {
      const note = row.unstamped > 0 ? words.unstamped(row.unstamped) : row.measured === 0 ? words.none : "";
      return line([`\`${row.adapter}\``, row.providers, row.measured, delay(row.median), delay(row.worst), note]);
    }),
  ].join("\n");
}

/** `page` with what sits between the two markers replaced. */
export function replaceBlock(page, block) {
  const begin = page.indexOf(BEGIN);
  const end = page.indexOf(END);
  if (begin === -1 || end < begin) throw new Error(`the page has no ${BEGIN} … ${END} block`);
  return `${page.slice(0, begin + BEGIN.length)}\n${block}\n${page.slice(end)}`;
}

async function watch({ out, minutes, intervalMinutes }) {
  const { CATALOG } = await import("../src/adapters/catalog.ts");
  const { getAdapter } = await import("../src/adapters/index.ts");
  const tracker = createTracker();
  const started = Date.now();
  const deadline = started + minutes * MINUTE_MS;
  /** @type {Record<string, number>} */
  const providers = {};
  for (const entry of CATALOG) providers[entry.adapter] = (providers[entry.adapter] ?? 0) + 1;
  let reads = 0;
  let failedReads = 0;

  const save = () => {
    /** @type {Run} */
    const run = {
      startedAt: new Date(started).toISOString(),
      endedAt: new Date().toISOString(),
      intervalMinutes,
      providers,
      reads,
      failedReads,
      observations: tracker.observations,
      unstamped: tracker.unstamped,
    };
    writeFileSync(out, `${JSON.stringify(run, null, 2)}\n`);
  };

  for (let cycle = 0; ; cycle += 1) {
    const queue = [...CATALOG];
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
          reads += 1;
          try {
            const status = await getAdapter(entry.adapter).fetchStatus(
              { id: entry.id, name: entry.name, baseUrl: entry.baseUrl, components: [] },
              { timeoutMs: TIMEOUT_MS },
            );
            tracker.record(entry, status.activeIncidents, new Date());
          } catch {
            // A failed read costs the next one its delay, as it does in the product.
            failedReads += 1;
          }
        }
      }),
    );
    // Written every cycle, so a job cut short still leaves what it measured.
    save();
    console.log(
      `${new Date().toISOString()} cycle ${cycle + 1}: ${tracker.observations.length} measured, ${failedReads}/${reads} reads failed`,
    );
    const next = Math.max(Date.now(), started + (cycle + 1) * intervalMinutes * MINUTE_MS);
    if (next >= deadline) return;
    await sleep(next - Date.now());
  }
}

function render(dir) {
  const root = resolve(import.meta.dirname, "..");
  /** @type {Run[]} */
  const runs = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")));
  const summary = summarise(runs, new Date());
  if (summary.runs === 0) throw new Error(`no run of the last ${WINDOW_DAYS} days under ${dir}`);
  for (const [language, file] of Object.entries(PAGES)) {
    const path = join(root, file);
    writeFileSync(path, replaceBlock(readFileSync(path, "utf8"), renderTable(summary, /** @type {"en" | "it"} */ (language))));
  }
  console.log(`detection: ${summary.runs} run(s), ${summary.rows.reduce((sum, row) => sum + row.measured, 0)} incidents`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, ...args] = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at === -1 ? fallback : args[at + 1];
  };
  const out = option("--out");
  const minutes = Number(option("--minutes", "300"));
  const intervalMinutes = Number(option("--interval", "3"));
  if (command === "watch" && out !== undefined && minutes > 0 && intervalMinutes > 0) {
    await watch({ out, minutes, intervalMinutes });
  } else if (command === "render" && args[0] !== undefined) {
    render(args[0]);
  } else {
    console.error("usage: detection-benchmark.mjs watch --out <file.json> [--minutes 300] [--interval 3] | render <dir>");
    process.exit(2);
  }
}
