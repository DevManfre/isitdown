// API latency budget — roadmap 8.2.
//
// The bundle has a budget; until this file, response times had none. A query
// that lost its index, or a read that went back to aggregating raw samples,
// passed every test in silence and surfaced as a support question months later
// — which is exactly how roadmap 8.1 was found, by hand, with the load test.
// `npm run check:latency` runs that load test in CI against the fleet below
// and fails when a route's p95 goes over its ceiling.
//
// The ceilings are wide against the CI runner's noise on purpose: a shared
// runner is slower than a laptop and varies run to run, and a red build for a
// 30% wobble would teach everybody to ignore this. What it must catch is a 10×
// jump, and every ceiling sits well under 10× what the route measures.
//
// The figures are tied to this fleet. `node tools/loadtest.mjs --providers=…`
// at any other size is a soak, not a check: it prints the same table and says
// which routes went over, without failing.
//
// CLI: npm run check:latency

/** The synthetic fleet the ceilings are measured on. */
export const FLEET = {
  providers: 200,
  days: 30,
  intervalMinutes: 3,
  /** Timed requests per route, after one untimed cold read. */
  runs: 20,
};

/**
 * p95 ceilings in milliseconds, per route, on `FLEET`.
 *
 * Set on 2026-12-04, right after roadmap 8.1, from two runs on a developer
 * laptop (p95 in brackets): about 5× what each route measured, and never under
 * 100 ms, because a route that answers in 3 ms varies by more than that on a
 * shared runner while the regressions worth catching — a scan instead of an
 * index — cost hundreds. For scale, `/status` took ~2.5 s here before 8.1.
 *
 * Raise a ceiling in the commit that makes the route slower, saying why and by
 * how much, measured — the way `bundle-budget.mjs` keeps its history.
 */
export const BUDGET_MS = {
  "/status": 600, // [94–115 ms]
  "/history?days=7": 1000, // [161–176 ms]
  "/history?days=30": 1000, // [171–184 ms]
  "/history?days=90": 1200, // [206–251 ms]
  "/incidents?page=1": 150, // [17–18 ms]
  "/search?q=error": 100, // [4 ms]
  "/notifications/log": 100, // [3–4 ms]
  "/metrics": 100, // [6–15 ms]
  "/widget": 100, // [4–7 ms]
  "/homeassistant": 100, // [6 ms]
};
