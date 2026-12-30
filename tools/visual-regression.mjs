#!/usr/bin/env node
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../src/core/logger.ts";
import { FIXTURES, NOW, seedVisualFixture } from "./visual/fixture.mjs";
import { withBrowser } from "./visual/chrome.mjs";
import { comparePng, decodePng, downscale } from "./visual/png.mjs";

/**
 * Visual regression for the dashboard (roadmap 7.1).
 *
 * The dashboard is large enough that a token change can quietly wreck a view
 * nobody opened — the last few slices shipped a tab favicon, a settings pair, a
 * badge and a card-gap fix, none of which any test could have caught. So: every
 * view, in both themes and both locales, rendered against a fixed fleet with a
 * frozen clock, and compared pixel by pixel with what was agreed.
 *
 *   node tools/visual-regression.mjs            # check against the baselines
 *   node tools/visual-regression.mjs --update   # agree to what it renders now
 *
 * A failure writes both images plus the count of moved pixels, so the reviewer
 * can see the change rather than being told a number.
 */

/**
 * The zone every frame is rendered in, on both sides of the protocol.
 *
 * The frozen instant below fixes *when* each page believes it is, but not
 * *where*: the History heatmap's hour columns, the marker form's default
 * datetime and the daily uptime buckets all render that instant as a wall
 * clock in the operator's own zone. A baseline captured in Europe/Rome and
 * checked on a UTC runner therefore differs by the offset, and the pair can
 * never both be green — which is exactly how four History frames drifted.
 *
 * `TZ` covers what the server formats, the browser override (see chrome.mjs)
 * covers what the bundle formats; they are the same value so the two halves
 * cannot drift apart.
 */
const TIME_ZONE = "UTC";
process.env["TZ"] = TIME_ZONE;

const ROOT = new URL("../", import.meta.url).pathname;
const BASELINE_DIR = join(ROOT, "test/visual/baseline");
const OUTPUT_DIR = join(ROOT, "test/visual/current");
const WEB_DIR = join(ROOT, "dist/ui/public");
/** The component catalog's build (roadmap 13.9), what `--stories` renders. */
const CATALOG_DIR = join(ROOT, "dist/catalog");

/** Every view the rail can reach, by its hash route. */
const VIEWS = [
  { name: "overview", hash: "#/overview" },
  // Roadmap 4.1. The Overview's edit mode, opened the way a bookmark opens it.
  { name: "overview-edit", hash: "#/overview?edit=1" },
  { name: "providers", hash: "#/providers" },
  { name: "incidents", hash: "#/incidents" },
  { name: "history", hash: "#/history" },
  { name: "delivery-log", hash: "#/delivery-log" },
  { name: "settings", hash: "#/settings" },
  // Roadmap 5.8. Outside the app shell, so it is the one frame with no rail and
  // no header in it — which is exactly the property worth a baseline.
  { name: "wallboard", hash: "#/wallboard" },
  // Roadmap 4.23.
  { name: "components", hash: "#/components" },

  // Roadmap 4.21: the states a view is in before it has anything to show,
  // reviewed together and pinned like the busy ones. Each names the fixture
  // it is drawn of (see `FIXTURES` in fixture.mjs); `offline` is a server
  // that hands out the dashboard and nothing else, the backend gone.
  { name: "overview-empty", hash: "#/overview", fixture: "empty" },
  { name: "providers-empty", hash: "#/providers", fixture: "empty" },
  { name: "components-empty", hash: "#/components", fixture: "empty" },
  { name: "incidents-quiet", hash: "#/incidents", fixture: "quiet" },
  { name: "history-quiet", hash: "#/history", fixture: "quiet" },
  { name: "delivery-log-quiet", hash: "#/delivery-log", fixture: "quiet" },
  { name: "overview-offline", hash: "#/overview", fixture: "offline" },

  // Roadmap 10.3: the oldest supported release's database, migrated by this
  // build and drawn as it is — no fixture seeded over it. Proves the views
  // render what an operator upgrading from v1.0.0 would see.
  { name: "overview-oldest", hash: "#/overview", fixture: "oldest" },
  { name: "history-oldest", hash: "#/history", fixture: "oldest" },
];

/** The file `oldest` is drawn of, written by tools/oldest-db.mjs. */
const OLDEST_DB = join(ROOT, "test/fixtures/db/oldest-supported.db");

/** Every fixture a view can be drawn of, in the order the run visits them. */
const RUN_FIXTURES = [...FIXTURES, "oldest", "offline"];

const THEMES = ["light", "dark"];

/**
 * The theme variants (roadmap 4.18) are audited but not baselined: they differ
 * from the two above in a handful of palette values, which `tokens.test.ts`
 * holds to arithmetic, so a picture of each would be four more files that move
 * whenever anything does. What only a browser can say — does the page *as
 * rendered* still pass axe, with these colours on these components — is what
 * this pass is for. Each is paired with the colour scheme its ground is built on.
 */
const AUDITED_VARIANTS = [
  { theme: "contrast", scheme: "light" },
  { theme: "colorblind", scheme: "light" },
  { theme: "oled", scheme: "dark" },
];
const AUDITED_VARIANT_VIEWS = ["overview", "providers", "incidents", "settings"];
const LOCALES = ["en", "it"];

/**
 * Languages drawn on a few views only (ALE-179). A translation moves a layout by
 * the length of its words, which the light theme shows as well as the dark, so
 * two dense views in one theme are enough to catch a label that no longer fits.
 */
const SAMPLED_LOCALES = ["nl", "pl", "ru", "tr", "uk"];
const SAMPLED_VIEWS = ["overview", "settings"];

/**
 * Drawn on every view, light only (ALE-180): Japanese stands for the three
 * languages whose script is not Inter's, where a line breaks and a label is cut
 * by other rules than the ones every other frame shows.
 */
const EVERY_VIEW_LOCALES = ["ja"];

/**
 * The web font a language's frames are drawn in. The product names system faces
 * only (`--font-cjk`), and a CI runner has none of them: it would draw empty
 * boxes, a laptop whatever it has. This is the last name in that stack.
 */
const HARNESS_FONTS = { ja: "Noto Sans JP" };

/** 16:10 at a laptop width: the shape the dashboard was designed against. */
const VIEWPORT = { width: 1440, height: 900 };

/**
 * Screenshots are compared after an 8× box downscale, which is what lets one
 * set of baselines hold on more than one machine: font rasterisation is not
 * portable, and the same page on a CI runner differs from the same page here
 * on up to 1.5% of its pixels along the edges of text alone. See `downscale`.
 *
 * Every threshold below is therefore counted in downscaled cells, each one an
 * 8×8 block of the original frame.
 */
const SCALE = 8;

/** Per-channel tolerance, in 0–255. Averaged-away antialiasing, nothing more. */
const CHANNEL_THRESHOLD = 12;

/**
 * How many cells may move at all, and how many may change colour outright,
 * before it counts as a regression.
 *
 * Measured rather than guessed. Cross-machine noise, over all 24 views: at most
 * 6 cells moved and never one recoloured. The changes this check exists to
 * catch, on the same frames: a status token edited moves 31 cells and recolours
 * 7, a vanished badge moves 19 and recolours 7, a four-pixel row shift moves
 * 500. The limits sit in the gap, nearer the noise than the signal.
 */
const MAX_MOVED = 12;
const MAX_RECOLOURED = 3;

/**
 * Cells a frame in a denser script may move (ALE-180). Kanji put more edges in a
 * cell than Latin letters do, so the same antialiasing noise moves more of them:
 * 16 between a laptop and a CI runner, on the one frame that repeats a status
 * word down eleven rows, and 6 at most on the others compared. How many may
 * change colour stays the same, which is what catches a badge or a status dot.
 */
const MAX_MOVED_DENSE = 24;

/**
 * What counts as "changed colour outright" per channel. Lower than it would be
 * at full resolution: averaging a block dilutes a small strong change into a
 * moderate one, and a status dot is a small strong change.
 */
const STRONG_THRESHOLD = 40;

/**
 * Rules axe may report on a frame without failing the run. Empty on purpose: a
 * waiver goes here with the reason beside it, in the diff, or it does not go
 * anywhere.
 *
 * @type {{ id: string, frame: RegExp, reason: string }[]}
 */
const ACCEPTED = [];

const shotName = (view, theme, locale) => `${view}-${theme}-${locale}.png`;

/**
 * Freezes this process's clock, before the server is loaded.
 *
 * Freezing only the browser's was not enough: the server buckets history by its
 * own clock, so a baseline recorded yesterday failed today with the uptime chart
 * shifted by exactly one day — Jun 15…Sep 7 became Jun 16…Sep 8, and the
 * percentages moved with it. The fixture, the server and the page now all read
 * the same instant, which is what makes a baseline hold on any day and on any
 * machine.
 *
 * Safe because this process is only ever the visual harness: nothing here polls
 * a provider, and the scheduler is never started.
 */
function freezeClock(at) {
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args) {
      super(...(args.length === 0 ? [at] : args));
    }
    static now() {
      return at;
    }
  }
  globalThis.Date = FrozenDate;
}

/**
 * The dashboard with no backend behind it — roadmap 4.21's "backend
 * unreachable" frame. The bundle is served so the page boots; every other
 * request has its connection dropped, which is what a stopped container looks
 * like from the browser.
 */
async function withOfflineServer(body) {
  const { default: express } = await import("express");
  const app = express();
  app.use(express.static(WEB_DIR, { index: "index.html" }));
  app.use((req) => req.socket.destroy());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  try {
    return await body(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * Pages open at once. Half the cores: each page is a renderer working beside the
 * server and the comparison in this process. `--jobs=1` draws them in turn.
 */
const JOBS = Number(process.argv.find((argument) => argument.startsWith("--jobs="))?.slice("--jobs=".length))
  || Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2)));

/** Runs `work` over every item, `JOBS` at a time. The first error stops the rest. */
async function eachFrame(items, work) {
  const queue = [...items];
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await work(item);
      } catch (error) {
        queue.length = 0;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));
}

/** Every item in both themes and both locales. */
const inEveryLook = (items) =>
  items.flatMap((item) => THEMES.flatMap((theme) => LOCALES.map((locale) => ({ item, theme, locale }))));

/** Every view in every look, plus the sampled languages on theirs. */
const viewFrames = (views) => [
  ...inEveryLook(views),
  ...views
    .filter((view) => SAMPLED_VIEWS.includes(view.name))
    .flatMap((item) => SAMPLED_LOCALES.map((locale) => ({ item, theme: "light", locale }))),
  ...views.flatMap((item) => EVERY_VIEW_LOCALES.map((locale) => ({ item, theme: "light", locale }))),
];

async function withServer(fixture, body) {
  if (fixture === "offline") return withOfflineServer(body);
  const dir = await mkdtemp(join(tmpdir(), "isitdown-visual-db-"));
  // Before the app module is loaded, not merely before the server listens:
  // `WEB_DIR` is read once at import time, and a static import would have
  // pinned the static root to a directory that only exists in a container.
  process.env["WEB_DIR"] = WEB_DIR;
  const dbPath = join(dir, "isitdown.db");
  if (fixture === "oldest") await copyFile(OLDEST_DB, dbPath);
  const { buildUiRuntime } = await import("../src/ui/runtime.ts");
  const runtime = await buildUiRuntime({
    dbPath,
    env: {},
    logger: createLogger("error", () => {}),
  });
  if (fixture !== "oldest") seedVisualFixture(runtime.db, fixture);

  // The scheduler is deliberately never started: a poll landing mid-run would
  // overwrite the fixture with whatever the real internet says today.
  const server = runtime.app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();

  try {
    return await body(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Prints what axe found, one block per rule with the frames it was found on,
 * and says whether there was nothing to print.
 *
 * Violations are not baselined: a screenshot can be agreed to, a barrier cannot.
 * A rule that has to be waived goes in `ACCEPTED` below with its reason, so the
 * exception is in the diff where a reviewer reads it rather than in a number.
 */
function reportAccessibility(found) {
  const live = found.filter((violation) => !ACCEPTED.some((rule) => rule.id === violation.id && rule.frame.test(violation.frame)));
  if (live.length === 0) return true;
  const byRule = new Map();
  for (const violation of live) {
    const entry = byRule.get(violation.id) ?? { violation, frames: [], targets: new Set(), summaries: new Map() };
    entry.frames.push(violation.frame);
    for (const node of violation.nodes) {
      entry.targets.add(node.target);
      entry.summaries.set(node.target, `${node.summary}\n${node.html}`);
    }
    byRule.set(violation.id, entry);
  }
  console.error(`axe found ${byRule.size} accessibility problem${byRule.size === 1 ? "" : "s"}:`);
  const verbose = process.argv.includes("--verbose");
  for (const { violation, frames, targets, summaries } of byRule.values()) {
    console.error(`  ${violation.id} (${violation.impact}): ${violation.help}`);
    console.error(`    on ${frames.length} frame${frames.length === 1 ? "" : "s"}: ${frames.slice(0, 4).join(", ")}${frames.length > 4 ? ", …" : ""}`);
    const shown = verbose ? targets.size : 5;
    for (const target of [...targets].slice(0, shown)) {
      console.error(`    ${target}`);
      // What axe says is wrong with this node — the contrast ratio, the name it
      // computed — which is the half of the report a selector cannot give.
      if (verbose) console.error(`      ${String(summaries.get(target)).replace(/\n\s*/g, " | ")}`);
    }
    if (targets.size > shown) console.error(`    … and ${targets.size - shown} more (--verbose lists them)`);
  }
  return false;
}

/**
 * Roadmap 13.9. Every story of the component catalog, in both themes and both
 * locales, each captured as the component's own box rather than a whole view:
 * a baseline a few hundred pixels across, which moves only when its component
 * does. The catalog's fake API answers every request, so no fixture database
 * and no server module — just its static build.
 */
async function renderStories(only, judge, accessibility) {
  const { default: express } = await import("express");
  const app = express();
  app.use(express.static(CATALOG_DIR));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/__catalog/`;
  try {
    await withBrowser({ frozenAt: NOW, timeZone: TIME_ZONE }, async ({ shot }) => {
      const { value: ids } = await shot({
        url: `${base}?list`,
        colorScheme: "light",
        storage: {},
        ...VIEWPORT,
        read: `JSON.parse(document.getElementById("story-ids").textContent)`,
      });
      // `--only=provider-tile` is every story of that component; a full id is one.
      const picked = ids.filter((id) => only === undefined || id === only || id.startsWith(`${only}--`));
      if (picked.length === 0) throw new Error(`no story matches --only=${only}`);
      await eachFrame(inEveryLook(picked), async ({ item: id, theme, locale }) => {
        const { png, violations } = await shot({
          url: `${base}?${new URLSearchParams({ story: id, theme, locale })}`,
          colorScheme: theme,
          storage: {},
          ...VIEWPORT,
          audit: true,
          // The component itself, or the error boundary standing in for it.
          clip: "#view > :first-child",
        });
        for (const violation of violations) accessibility.push({ frame: `${id}-${theme}-${locale}`, ...violation });
        await judge(shotName(id, theme, locale), png);
      });
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Where `--readme` writes the README's screenshots (roadmap 14.4). */
const SCREENS_DIR = join(ROOT, "docs/img/screens");

/**
 * The frames the README shows: one per view a newcomer asks about, plus the
 * incident page, which no rail entry reaches.
 */
const SCREENS = [
  { name: "overview", hash: "#/overview" },
  { name: "history", hash: "#/history" },
  { name: "incident", hash: "#/incidents/anthropic/i-visual-1" },
  { name: "settings", hash: "#/settings" },
];

/**
 * Roadmap 14.4. The README's screenshots, drawn by this harness rather than by
 * hand: same fixture, same frozen clock, same browser that resolves no host but
 * the loopback — so no third-party favicon ends up in a published picture, and
 * an unchanged dashboard redraws byte-for-byte the same files, which is what
 * lets the release flow run this every time and commit only what moved.
 *
 * English frames for README.md, Italian for README.it.md, both themes. Not
 * compared with anything and not audited: `test:visual` already does both, on
 * the same views.
 */
async function renderScreens() {
  await mkdir(SCREENS_DIR, { recursive: true });
  await withServer("default", async (base) => {
    await withBrowser({ frozenAt: NOW, timeZone: TIME_ZONE }, async ({ shot }) => {
      for (const view of SCREENS) {
        for (const theme of THEMES) {
          for (const locale of LOCALES) {
            const { png } = await shot({
              url: `${base}/${view.hash}`,
              colorScheme: theme,
              storage: { "isitdown.theme": theme, "isitdown.uiLocale": locale },
              ...VIEWPORT,
            });
            await writeFile(join(SCREENS_DIR, shotName(view.name, theme, locale)), png);
          }
        }
      }
    });
  });
  console.log(`${SCREENS.length * THEMES.length * LOCALES.length} screenshots written to docs/img/screens`);
}

async function main() {
  if (process.argv.includes("--readme")) {
    if (!existsSync(join(WEB_DIR, "index.html"))) {
      console.error(`no bundle at ${WEB_DIR}. Run "npm run build:ui" first.`);
      process.exit(1);
    }
    freezeClock(NOW);
    await renderScreens();
    return;
  }
  const update = process.argv.includes("--update");
  const only = process.argv.find((argument) => argument.startsWith("--only="))?.slice("--only=".length);
  // Roadmap 13.9: the catalog's stories, one component per frame, instead of
  // whole views. Their own baselines, beside the views' rather than among them.
  const stories = process.argv.includes("--stories");
  const baselineDir = stories ? join(BASELINE_DIR, "stories") : BASELINE_DIR;
  const outputDir = stories ? join(OUTPUT_DIR, "stories") : OUTPUT_DIR;

  const bundle = stories ? join(CATALOG_DIR, "__catalog", "index.html") : join(WEB_DIR, "index.html");
  if (!existsSync(bundle)) {
    console.error(`no bundle at ${bundle}. Run "npm run ${stories ? "build:catalog" : "build:ui"}" first.`);
    process.exit(1);
  }

  // Before the fixture is written and before the server module is loaded.
  freezeClock(NOW);

  await mkdir(update ? baselineDir : outputDir, { recursive: true });
  const failures = [];
  const written = [];

  /** Writes one frame, and unless agreeing, compares it with its baseline. */
  async function judge(name, png) {
    const path = join(update ? baselineDir : outputDir, name);
    await writeFile(path, png);
    written.push(name);
    if (update) return;

    const baselinePath = join(baselineDir, name);
    if (!existsSync(baselinePath)) {
      failures.push(`${name}: no baseline yet — review ${path} and re-run with --update`);
      return;
    }
    const result = comparePng(
      downscale(decodePng(await readFile(baselinePath)), SCALE),
      downscale(decodePng(png), SCALE),
      CHANNEL_THRESHOLD,
      STRONG_THRESHOLD,
    );
    if (result.sizeChanged) {
      failures.push(`${name}: the frame changed size`);
    } else if (result.differing > (EVERY_VIEW_LOCALES.some((locale) => name.endsWith(`-${locale}.png`)) ? MAX_MOVED_DENSE : MAX_MOVED)) {
      failures.push(
        `${name}: ${result.differing} of ${result.total} cells moved (${(result.ratio * 100).toFixed(2)}%) — see ${path}`,
      );
    } else if (result.recoloured > MAX_RECOLOURED) {
      failures.push(`${name}: ${result.recoloured} cells changed colour outright — see ${path}`);
    }
  }
  // What axe found on every frame (roadmap 4.20). Gathered across the run and
  // reported together, so one bad token is one line per frame rather than a run
  // that stops at the first.
  const accessibility = [];

  if (stories) await renderStories(only, judge, accessibility);

  for (const fixture of stories ? [] : RUN_FIXTURES) {
    const views = VIEWS.filter(
      (view) => (view.fixture ?? "default") === fixture && (only === undefined || view.name === only),
    );
    if (views.length === 0) continue;
    await withServer(fixture, async (base) => {
      await withBrowser({ frozenAt: NOW, timeZone: TIME_ZONE }, async ({ shot }) => {
        await eachFrame(viewFrames(views), async ({ item: view, theme, locale }) => {
          const { png, violations } = await shot({
            url: `${base}/${view.hash}`,
            colorScheme: theme,
            // Written straight into localStorage, which is where the pre-paint
            // script in index.html reads both from — the same path an
            // operator's own browser takes.
            storage: { "isitdown.theme": theme, "isitdown.uiLocale": locale },
            webFont: HARNESS_FONTS[locale],
            ...VIEWPORT,
            audit: true,
          });
          for (const violation of violations) {
            accessibility.push({ frame: `${view.name}-${theme}-${locale}`, ...violation });
          }
          await judge(shotName(view.name, theme, locale), png);
        });
        const audited = views.filter((view) => AUDITED_VARIANT_VIEWS.includes(view.name));
        const variants = AUDITED_VARIANTS.flatMap((variant) => audited.map((view) => ({ ...variant, view })));
        await eachFrame(variants, async ({ theme, scheme, view }) => {
          const { violations } = await shot({
            url: `${base}/${view.hash}`,
            colorScheme: scheme,
            storage: { "isitdown.theme": theme, "isitdown.uiLocale": "en" },
            ...VIEWPORT,
            audit: true,
          });
          for (const violation of violations) accessibility.push({ frame: `${view.name}-${theme}-en`, ...violation });
        });
      });
    });
  }

  // Frames land in whichever order they finish; the report should not.
  failures.sort();
  accessibility.sort((left, right) => left.frame.localeCompare(right.frame));
  const accessible = reportAccessibility(accessibility);

  if (update) {
    // A view that was removed leaves a baseline nothing renders any more, and a
    // stale baseline is a check that passes for the wrong reason.
    const stale = (await readdir(baselineDir)).filter(
      (name) => name.endsWith(".png") && !written.includes(name),
    );
    if (only === undefined) {
      for (const name of stale) await rm(join(baselineDir, name));
    }
    console.log(`agreed ${written.length} baselines${stale.length > 0 && only === undefined ? `, dropped ${stale.length} stale` : ""}`);
    // Agreeing to a picture is not agreeing to a violation: the baselines are
    // written, and the run still fails so the two are not mistaken for one.
    if (!accessible) process.exit(1);
    return;
  }

  if (failures.length > 0 || !accessible) {
    if (failures.length === 0) process.exit(1);
    console.error(`visual regression in ${failures.length} of ${written.length} views:`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error("\nIf the change is intended: node tools/visual-regression.mjs --update");
    process.exit(1);
  }

  console.log(`${written.length} views match their baselines`);
  await rm(outputDir, { recursive: true, force: true });
}

await main();
