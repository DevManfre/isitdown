import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A screenshot driver on top of the Chromium build Playwright already cached,
 * spoken to over the DevTools protocol.
 *
 * Why not `npx playwright screenshot`: that CLI can set a colour scheme and
 * load a storage state, but it cannot stop the page's clock — and a dashboard
 * full of "4 minutes ago" labels and a live poll countdown produces a different
 * image every run, which is a visual baseline that fails for reasons nobody
 * changed. Over CDP the clock is frozen before the first script runs, so two
 * runs a week apart produce the same pixels.
 *
 * Why not the Playwright API: it is not a dependency of this project and cannot
 * be imported from the npx cache (see CLAUDE.md). The protocol underneath it is
 * a WebSocket, which this runtime speaks natively.
 */

const CACHE = join(homedir(), ".cache", "ms-playwright");

/**
 * axe-core's browser build, read once. Injected into the page after it has
 * settled rather than loaded by it: the dashboard ships no test code, and the
 * audit has to see the page exactly as an operator's browser built it.
 */
const AXE_PATH = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/**
 * The rule sets an audit runs: WCAG 2.0 and 2.1 at A and AA, and 2.2's AA
 * additions. Best-practice rules are left out on purpose — they flag things like
 * "page has no landmark" that are opinions, where these are the success
 * criteria the dashboard's own skill (`dashboard-a11y`) already holds it to.
 */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** The cached Chromium binaries, newest revision first. */
function findChromium() {
  if (!existsSync(CACHE)) return null;
  const candidates = readdirSync(CACHE)
    .filter((name) => name.startsWith("chromium"))
    .map((name) => {
      const revision = Number.parseInt(name.split("-")[1] ?? "0", 10);
      const headless = join(CACHE, name, "chrome-headless-shell-linux64", "chrome-headless-shell");
      const full = join(CACHE, name, "chrome-linux64", "chrome");
      const legacy = join(CACHE, name, "chrome-linux", "chrome");
      return { revision, path: [headless, full, legacy].find((candidate) => existsSync(candidate)) };
    })
    .filter((candidate) => candidate.path !== undefined)
    .sort((left, right) => right.revision - left.revision);
  return candidates[0]?.path ?? null;
}

/** Longest one DevTools command may take before the browser counts as stuck. */
const COMMAND_TIMEOUT_MS = 60_000;

/**
 * Pages that may never settle before the run gives up. One broken view is worth
 * capturing in every theme and locale; past that the cause is the machine or
 * the build, and each further page would only add its whole timeout.
 */
const MAX_UNSETTLED = 8;

/**
 * One CDP connection, with the request/response bookkeeping the protocol needs.
 * A browser that dies or hangs rejects what is waiting on it: left pending, the
 * run would wait forever.
 */
function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let nextId = 1;

    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data));
      const waiter = pending.get(frame.id);
      if (waiter === undefined) return;
      pending.delete(frame.id);
      if (frame.error !== undefined) waiter.reject(new Error(`${frame.error.message} (${frame.method ?? "cdp"})`));
      else waiter.resolve(frame.result);
    });
    socket.addEventListener("error", () => reject(new Error(`cannot reach the browser at ${url}`)));
    socket.addEventListener("close", () => {
      for (const waiter of pending.values()) waiter.reject(new Error("the browser closed the connection mid-run"));
      pending.clear();
    });
    socket.addEventListener("open", () =>
      resolve({
        send: (method, params = {}, sessionId) =>
          new Promise((ok, fail) => {
            const id = nextId;
            nextId += 1;
            if (socket.readyState !== WebSocket.OPEN) {
              fail(new Error(`the browser is gone (${method})`));
              return;
            }
            const timer = setTimeout(() => {
              pending.delete(id);
              fail(new Error(`the browser did not answer ${method} within ${COMMAND_TIMEOUT_MS}ms`));
            }, COMMAND_TIMEOUT_MS);
            pending.set(id, {
              resolve: (value) => (clearTimeout(timer), ok(value)),
              reject: (error) => (clearTimeout(timer), fail(error)),
            });
            socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
          }),
        close: () => socket.close(),
      }),
    );
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Launches the browser, yields a `shot()` function, and cleans up after itself.
 *
 * `frozenAt` is the epoch millisecond every page believes it is. It is applied
 * with `Page.addScriptToEvaluateOnNewDocument`, so it is in place before the
 * bundle's first line — the dashboard's relative timestamps and its countdown
 * then render the same words forever.
 *
 * `timeZone` is the zone that instant is rendered in. Freezing the clock alone
 * is not enough: an hour column, a date input's default and a daily bucket are
 * wall-clock readings, so without an override they follow whichever machine is
 * capturing and a laptop's frames never match a CI runner's.
 */
export async function withBrowser(options, body) {
  const binary = findChromium();
  if (binary === null) {
    throw new Error(
      `no cached Chromium under ${CACHE}. Run "npx --yes playwright@1.64.1 install chromium" once, then retry.`,
    );
  }

  const profile = await mkdtemp(join(tmpdir(), "isitdown-visual-"));
  const chrome = spawn(
    binary,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--hide-scrollbars",
      // The page must not be throttled or animated into a different image.
      "--disable-background-timer-throttling",
      "--force-prefers-reduced-motion",
      // Entry fades run on the main thread, not the compositor: on a busy
      // machine the compositor could miss the last step of a finished fade and
      // leave that element unpainted for good, over a complete DOM.
      "--disable-threaded-animation",
      "--force-device-scale-factor=1",
      "--font-render-hinting=none",
      // Only our own server and the font CDN may answer. The provider tiles ask
      // each provider's own domain for a favicon and fall back to DuckDuckGo's
      // icon service (see faviconCandidates), so a run with the internet
      // reachable bakes third-party bytes into the baseline: the tile draws
      // whichever icon that CDN served, at whichever size, and draws the
      // three-letter label when it served nothing in time. That is a baseline
      // that changes when someone else's icon does, and it is what made the
      // overview shot flap between two stable images. Resolving those hosts to
      // nothing makes the label the only outcome.
      //
      // fonts.googleapis.com and fonts.gstatic.com stay reachable because
      // index.html loads Inter and JetBrains Mono from them: blocking those too
      // renders every view in whatever fallback face the machine happens to
      // have, which differs between a laptop and a CI runner — a far worse
      // baseline than the favicons ever were. Serving the two families from our
      // own bundle would end that dependency; until then they are fetched here
      // exactly as an operator's browser fetches them.
      "--host-resolver-rules=MAP * ~NOTFOUND," +
        " EXCLUDE 127.0.0.1, EXCLUDE fonts.googleapis.com, EXCLUDE fonts.gstatic.com",
      // Sandbox off: this runs in containers and CI as a non-root user with no
      // user namespaces, where the sandbox cannot start at all. The only page
      // it ever loads is our own server on localhost.
      "--no-sandbox",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const endpoint = await new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(() => reject(new Error("the browser never reported a debugging endpoint")), 30_000);
    chrome.stderr.on("data", (chunk) => {
      buffered += String(chunk);
      const match = /ws:\/\/[^\s]+/.exec(buffered);
      if (match === null) return;
      clearTimeout(timer);
      resolve(match[0]);
    });
    chrome.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the browser exited with code ${code} before it was ready`));
    });
  });

  const browser = await connect(endpoint);
  const axeSource = await readFile(AXE_PATH, "utf8");
  let unsettled = 0;
  /**
   * Browser contexts no shot is using. Pages drawn at the same time must not
   * share a `localStorage`: theme and locale live there, so one page would
   * repaint in its neighbour's. Reused, not made per shot, to keep the font cache.
   */
  const idleContexts = [];

  /**
   * Waits for the page to stop changing, rather than for a fixed number of
   * milliseconds.
   *
   * A fixed wait is what made the first baselines wrong: the Overview holds its
   * entry cascade until its queries land, so 1.2s caught it with one status
   * ring drawn and the provider rows still missing. Two signals settle it —
   * no animation is running (which covers the staggered entry and every CSS
   * delay, since a delayed animation still reports as running), and the markup
   * has stopped growing between polls.
   */
  async function waitForQuiet(send, url, { timeoutMs = 20_000, stableChecks = 3, intervalMs = 150 } = {}) {
    // `performance`, not `Date`: the harness freezes this process's `Date`, and
    // a deadline read from a stopped clock never comes.
    const deadline = performance.now() + timeoutMs;
    let previous = "";
    let stable = 0;
    while (performance.now() < deadline) {
      const { result } = await send("Runtime.evaluate", {
        expression: `(() => {
          // The dashboard's own readiness signal: ViewFrame stamps
          // data-animate on #view the moment the view's first loads have come
          // back (see useViewReady). Without waiting for it, an empty document
          // reads as "quiet" — which is how a blank page got agreed as a
          // baseline.
          //
          // And the web fonts, which load from Google Fonts after the page
          // does. The entry cascade's stagger used to cover that wait by
          // accident; once reduced motion stopped holding entries for their
          // delays, a slower runner captured the fallback face first and every
          // line of text in every view "moved".
          const ready =
            document.querySelector("#view[data-animate]") !== null && document.fonts.status === "loaded" &&
            globalThis.__webFontPending !== true;
          const running = document.getAnimations().filter((a) => a.playState === "running").length;
          return (ready ? "ready" : "waiting") + "|" + running + "|" + document.body.innerHTML.length;
        })()`,
        returnByValue: true,
      });
      const snapshot = String(result.value ?? "");
      const [ready, running] = snapshot.split("|");
      stable = ready === "ready" && running === "0" && snapshot === previous ? stable + 1 : 0;
      previous = snapshot;
      if (stable >= stableChecks) return;
      await sleep(intervalMs);
    }
    // Not fatal: a page that never settles is worth capturing and comparing
    // anyway — a permanent spinner is exactly the kind of regression this
    // check should show rather than hide behind a timeout.
    console.warn(`page never went quiet within ${timeoutMs}ms: ${url}`);
    unsettled += 1;
    if (unsettled >= MAX_UNSETTLED) {
      throw new Error(`${unsettled} pages never went quiet, giving up: is the build broken, or fonts.googleapis.com unreachable?`);
    }
  }

  /**
   * Runs axe over the settled page and returns what it found, trimmed to what a
   * reviewer needs: the rule, how bad, and one selector per offending node. The
   * raw result carries the whole DOM of every node, which is megabytes.
   */
  async function audit(send, axeSource) {
    await send("Runtime.evaluate", { expression: axeSource });
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `axe.run(document, {
        runOnly: { type: "tag", values: ${JSON.stringify(AXE_TAGS)} },
        resultTypes: ["violations"],
      }).then((report) => report.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.map((node) => ({ target: node.target.join(" "), summary: node.failureSummary, html: node.html.slice(0, 240) })),
      })))`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails !== undefined) {
      throw new Error(`axe failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    }
    return result.value ?? [];
  }

  /**
   * `clip`, a selector: capture that element's box rather than the viewport —
   * a story's component alone (roadmap 13.9), so its baseline moves only when
   * the component does. `read`, an expression evaluated on the settled page,
   * whose value comes back as `value`. `webFont`, a Google Fonts family the page
   * does not load itself, for a script the machine may have no face for.
   */
  async function shot({ url, colorScheme, storage, width, height, audit: wantAudit = false, clip, read, webFont }) {
    const browserContextId = idleContexts.pop() ?? (await browser.send("Target.createBrowserContext")).browserContextId;
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => browser.send(method, params, sessionId);

    try {
      await send("Page.enable");
      await send("Runtime.enable");
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      // Must precede navigation, like the frozen clock: the bundle reads the
      // zone as it formats its first labels.
      await send("Emulation.setTimezoneOverride", { timezoneId: options.timeZone });
      await send("Emulation.setEmulatedMedia", {
        media: "screen",
        features: [
          { name: "prefers-color-scheme", value: colorScheme },
          // The dashboard leans on motion; a baseline has to be of the page at
          // rest, not of whichever frame the capture happened to land on.
          { name: "prefers-reduced-motion", value: "reduce" },
        ],
      });

      // The clock, and the choices the pre-paint script reads, both before the
      // document exists — the theme is stamped on <html> by an inline script in
      // index.html, so a storage write after load would be a beat too late.
      await send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const frozen = ${options.frozenAt};
          const RealDate = Date;
          class FrozenDate extends RealDate {
            constructor(...args) {
              super(...(args.length === 0 ? [frozen] : args));
            }
            static now() {
              return frozen;
            }
          }
          globalThis.Date = FrozenDate;
          globalThis.performance.now = () => 0;
          try {
            for (const [key, value] of Object.entries(${JSON.stringify(storage)})) {
              localStorage.setItem(key, value);
            }
          } catch {
            /* a blocked localStorage only costs the pre-paint hint */
          }
          // The wallboard's QR code (roadmap 4.26) encodes this page's own
          // address, and the harness serves on a port the OS picks every run,
          // so its modules are different in every capture. They are blanked,
          // not the card: the white square and its caption stay in the frame,
          // so a code that goes missing or moves is still a difference.
          document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = '[data-slot="qr-code"] path { visibility: hidden; }';
            document.head.appendChild(style);
            const family = ${JSON.stringify(webFont ?? null)};
            if (family === null) return;
            globalThis.__webFontPending = true;
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(family) + ":wght@400;500;600&display=swap";
            link.onload = () => { globalThis.__webFontPending = false; };
            document.head.appendChild(link);
          });
        })();`,
      });

      await send("Page.navigate", { url });
      // The wait is on the app rather than on the network: Chromium's load
      // event fires before the dashboard's own queries land.
      await waitForQuiet(send, url);

      // Before the capture, on the same settled page: nothing the audit does
      // (it injects a script and reads the DOM) changes a pixel.
      const violations = wantAudit ? await audit(send, axeSource) : [];
      const value = read === undefined ? undefined : (await send("Runtime.evaluate", { expression: read, returnByValue: true })).result.value;
      let box;
      if (clip !== undefined) {
        const { result } = await send("Runtime.evaluate", {
          expression: `(() => {
            const node = document.querySelector(${JSON.stringify(clip)});
            if (node === null) return null;
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x: Math.floor(x), y: Math.floor(y + scrollY), width: Math.ceil(width), height: Math.ceil(height), scale: 1 };
          })()`,
          returnByValue: true,
        });
        if (result.value === null) throw new Error(`${url}: nothing matches ${clip} to capture`);
        if (result.value.y + result.value.height > height) throw new Error(`${url}: ${clip} is taller than the ${height}px window`);
        box = result.value;
      }
      // Never `captureBeyondViewport`: it resizes the page for the capture,
      // which replays every entry animation and caught the tile's bars at their
      // first frame. A clipped element must fit the window it was given.
      const { data } = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
        ...(box === undefined ? {} : { clip: box }),
      });
      return { png: Buffer.from(data, "base64"), violations, value };
    } finally {
      // A browser already gone must not replace the error that says why.
      await browser.send("Target.closeTarget", { targetId }).catch(() => undefined);
      idleContexts.push(browserContextId);
    }
  }

  try {
    return await body({ shot });
  } finally {
    browser.close();
    chrome.kill("SIGKILL");
    // Wait for the process to actually be gone before taking its profile
    // directory away: SIGKILL returns immediately while Chromium's helper
    // processes are still writing, and removing the directory under them threw
    // ENOTEMPTY — in a `finally`, which turned a passing check into exit 1 with
    // no result printed.
    await Promise.race([
      new Promise((resolve) => chrome.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000).unref()),
    ]);
    // And a leftover temp directory is not a reason to fail: it is /tmp.
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}
