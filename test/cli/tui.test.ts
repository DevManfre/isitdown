import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCE_LOCALE, t } from "../../src/core/i18n/index.ts";
import { ArgsError } from "../../src/cli/watch/args.ts";
import { parseTuiArgs } from "../../src/cli/tui/args.ts";
import { render, type RenderContext } from "../../src/cli/tui/render.ts";
import { createTui, decodeKeys } from "../../src/cli/tui/run.ts";
import type { TuiProvider } from "../../src/cli/tui/schema.ts";
import { applyProviders, handleKey, initialState, type Key, type TuiState } from "../../src/cli/tui/state.ts";
import type { ReadApi } from "../../src/cli/mcp/api.ts";
import { WriteRefused, type WriteApi } from "../../src/cli/write/run.ts";

/**
 * Roadmap 12.4: the keyboard TUI. The keyboard is a pure function
 * (`handleKey`), the screen is a pure function (`render`), and the loop
 * between them runs against a fake API — so every screen below is a text
 * snapshot taken without a terminal.
 */

const translate = (key: string, params?: Record<string, string | number>): string => t(SOURCE_LOCALE, key, params);
const URL_ = "http://localhost:3000";
const ctx = (columns = 80, rows = 24): RenderContext => ({ url: URL_, columns, rows, translate, color: false });

const provider = (id: string, name: string, extra: Partial<TuiProvider> = {}): TuiProvider => ({
  id,
  name,
  enabled: true,
  overallStatus: "operational",
  fetchedAt: "2026-12-13T10:00:00.000Z",
  uptime90: 99.95,
  mutedUntil: null,
  components: [],
  activeIncidents: [],
  ...extra,
});

const FLEET: TuiProvider[] = [
  provider("github", "GitHub", {
    overallStatus: "major_outage",
    uptime90: 98.5,
    mutedUntil: "2026-12-13T12:00:00.000Z",
    components: [
      { id: "api", name: "API Requests", status: "major_outage" },
      { id: "actions", name: "Actions", status: "operational" },
    ],
    activeIncidents: [{ id: "i1", name: "Elevated error rates", impact: "major", status: "investigating", updatedAt: "2026-12-13T09:00:00.000Z" }],
  }),
  provider("cloudflare", "Cloudflare", { overallStatus: "degraded" }),
  provider("anthropic", "Anthropic"),
];

const press = (state: TuiState, ...keys: Key[]): TuiState => keys.reduce((s, key) => handleKey(s, key).state, state);
const char = (c: string): Key => ({ name: "char", char: c });
const loaded = (canWrite = true): TuiState => applyProviders(initialState(canWrite), FLEET);
const trimmed = (lines: string[]): string => lines.map((line) => line.trimEnd()).join("\n");

test("args: environment first, flags override, a bad refresh is a usage error", () => {
  assert.deepEqual(parseTuiArgs([], { ISITDOWN_URL: "http://box:3000", API_TOKEN: "t" }), {
    url: "http://box:3000",
    token: "t",
    refreshMs: 30_000,
  });
  assert.equal(parseTuiArgs(["--refresh", "5", "--token", "x"], {}).refreshMs, 5000);
  assert.throws(() => parseTuiArgs(["--refresh", "0"], {}), ArgsError);
  assert.throws(() => parseTuiArgs(["--nope"], {}), ArgsError);
  assert.throws(() => parseTuiArgs(["--url", "not a url"], {}), ArgsError);
});

test("keys: arrows, enter, backspace and pasted text decode; an unknown escape sequence is dropped", () => {
  assert.deepEqual(decodeKeys("\x1b[A\x1b[Bgh\r\x7f"), [
    { name: "up" },
    { name: "down" },
    { name: "char", char: "g" },
    { name: "char", char: "h" },
    { name: "enter" },
    { name: "backspace" },
  ]);
  assert.deepEqual(decodeKeys("\x1b[1;5A"), []);
  assert.deepEqual(decodeKeys("\x1b"), [{ name: "escape" }]);
  assert.deepEqual(decodeKeys("\x03"), [{ name: "ctrl-c" }]);
});

test("list screen at 80×24: every provider, its status as text, the cursor mark and the keys", () => {
  const screen = render(loaded(), ctx());
  assert.equal(screen.length, 24);
  assert.ok(screen.every((line) => [...line].length <= 80), "nothing wider than the terminal");
  assert.equal(
    trimmed(screen.slice(0, 6)),
    [
      "IsItDown — http://localhost:3000",
      "  PROVIDER                                     STATUS          UPTIME 90D",
      "› GitHub                                       Major outage    98.50%      muted",
      "  Cloudflare                                   Degraded        99.95%",
      "  Anthropic                                    Operational     99.95%",
      "3 of 3 providers",
    ].join("\n"),
  );
  assert.equal(screen[23], "↑↓ move  Enter open  / filter  r refresh  m mute  u unmute  p poll  q quit");
});

test("without a token the write keys are not offered, and pressing one says why", () => {
  const state = loaded(false);
  assert.equal(render(state, ctx())[23], "↑↓ move  Enter open  / filter  r refresh  q quit");
  const after = press(state, char("m"));
  assert.equal(after.pending, null);
  assert.match(render(after, ctx())[22] ?? "", /Read-only: set ISITDOWN_TOKEN/);
});

test("the filter narrows the list by name or id, and Esc clears it", () => {
  let state = press(loaded(), char("/"), char("c"), char("l"));
  assert.match(trimmed(render(state, ctx())), /Filter: cl_\n[\s\S]*› Cloudflare[\s\S]*1 of 3 providers/);
  state = press(state, { name: "enter" });
  assert.match(render(state, ctx())[1] ?? "", /^Filter: cl$/);
  state = press(state, char("z"), char("z"));
  assert.equal(state.filter, "cl", "after Enter, letters are keys again, not filter text");
  state = press(state, char("/"), char("z"));
  assert.match(trimmed(render(state, ctx())), /No provider matches “clz”/);
  state = press(state, { name: "escape" });
  assert.equal(state.filter, "");
});

test("the cursor stays on its provider when a refresh reorders the fleet", () => {
  const state = press(loaded(), { name: "down" });
  const reordered = applyProviders(state, [FLEET[2] as TuiProvider, FLEET[1] as TuiProvider, FLEET[0] as TuiProvider]);
  assert.equal(reordered.cursor, 1);
  assert.equal(press(loaded(), { name: "up" }).cursor, 0, "the cursor stops at the top");
  assert.equal(press(loaded(), { name: "pagedown" }).cursor, 2, "and at the bottom");
});

test("a long fleet scrolls with the cursor and still fits the screen", () => {
  const many = Array.from({ length: 60 }, (_, i) => provider(`p${i}`, `Provider ${i}`));
  let state = applyProviders(initialState(true), many);
  state = press(state, ...Array.from({ length: 40 }, (): Key => ({ name: "down" })));
  const screen = render(state, ctx());
  assert.equal(screen.length, 24);
  assert.ok(screen.some((line) => line.startsWith("› Provider 40 ")));
  assert.match(screen[21] ?? "", /^60 of 60 providers/);
});

test("before the first answer the list says loading, not empty; an empty fleet says empty", () => {
  assert.match(trimmed(render(initialState(true), ctx())), /Loading…/);
  assert.match(trimmed(render(applyProviders(initialState(true), []), ctx())), /No providers configured/);
});

test("detail screen: components, active incidents, the 90-day chart and recent incidents", () => {
  let state = press(loaded(), { name: "enter" });
  assert.equal(state.view, "detail");
  assert.match(trimmed(render(state, ctx())), /LAST 90 DAYS\n  Loading…/);
  const days = Array.from({ length: 90 }, (_, i) => ({
    day: `d${i}`,
    status: i === 89 ? ("major_outage" as const) : i === 50 ? ("degraded" as const) : i < 5 ? ("unknown" as const) : ("operational" as const),
  }));
  state = {
    ...state,
    detail: {
      providerId: "github",
      error: null,
      history: { providerId: "github", buckets: days, dailySeries: [], sampleCount: 100, incidentCount: 3, downtimeMinutes: 42 },
      incidents: [
        { providerId: "github", incidentId: "i1", name: "Elevated error rates", impact: "major", startedAt: "2026-12-13T08:00:00.000Z", resolvedAt: null },
        { providerId: "github", incidentId: "i0", name: "Slow pushes", impact: "minor", startedAt: "2026-12-01T08:00:00.000Z", resolvedAt: "2026-12-01T09:00:00.000Z" },
      ],
    },
  };
  const screen = render(state, ctx());
  assert.equal(screen.length, 24);
  assert.ok(screen.every((line) => [...line].length <= 80));
  const strip = "·····" + "█".repeat(45) + "▆" + "█".repeat(38) + "▂";
  assert.equal(
    trimmed(screen),
    [
      "GitHub — Major outage · muted until 2026-12-13 12:00 UTC",
      "Uptime 90d: 98.50% · read 2026-12-13 10:00 UTC",
      "",
      "COMPONENTS",
      "  Major outage  API Requests",
      "  Operational   Actions",
      "",
      "ACTIVE INCIDENTS",
      "  • Elevated error rates (major, investigating)",
      "",
      "LAST 90 DAYS",
      `  ${strip.slice(0, 78)}`,
      `  ${strip.slice(78)}`,
      "  █ Operational  ▆ Degraded  ▄ Partial outage  ▂ Major outage  · no data",
      "  3 incidents · 42 min of downtime",
      "",
      "RECENT INCIDENTS",
      "  2026-12-13  ongoing  Elevated error rates",
      "  2026-12-01  resolved  Slow pushes",
      "",
      "",
      "",
      "",
      "Esc back  r refresh  m mute  u unmute  p poll  q quit",
    ].join("\n"),
  );
  assert.equal(press(state, { name: "escape" }).view, "list");
});

test("a resize is just another render: narrower and shorter, still exact", () => {
  const screen = render(loaded(), ctx(50, 10));
  assert.equal(screen.length, 10);
  assert.ok(screen.every((line) => [...line].length <= 50), screen.join("\n"));
  assert.match(screen[2] ?? "", /^› GitHub {2,}Major outage/);
});

test("a write asks y/N first; anything but y cancels", () => {
  let state = press(loaded(), char("m"));
  assert.deepEqual(state.pending, { command: "mute", provider: "github" });
  assert.match(render(state, ctx())[22] ?? "", /\[y\/N\]$/);
  const yes = handleKey(state, char("y"));
  assert.deepEqual(yes.effect, { type: "write", action: { command: "mute", provider: "github" } });
  state = press(state, char("n"));
  assert.equal(state.pending, null);
  assert.match(render(state, ctx())[22] ?? "", /Cancelled\./);
});

function fakeApi(fleet: TuiProvider[]): ReadApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async get(path, query, schema) {
      calls.push(`${path}?${new URLSearchParams(query as Record<string, string>).toString()}`);
      const answers: Record<string, unknown> = {
        "/status": { providers: fleet, serverNow: "2026-12-13T10:00:00.000Z" },
        "/history": { providerId: "github", buckets: [{ day: "2026-12-13", status: "operational" }], dailySeries: [], sampleCount: 1, incidentCount: 0, downtimeMinutes: 0 },
        "/incidents": { page: { items: [], page: 1, pageSize: 5, total: 0 } },
      };
      return schema.parse(answers[path]);
    },
  };
}

test("the loop: refresh, open a provider, mute it, and a refused write shows the server's reason", async () => {
  const api = fakeApi(FLEET);
  const sent: string[] = [];
  let refuse = false;
  const writeApi: WriteApi = {
    async send(method, path, _body, schema) {
      sent.push(`${method} ${path}`);
      if (refuse) throw new WriteRefused(403, "forbidden");
      return schema.parse({ mutedUntil: "2026-12-13T11:00:00.000Z" });
    },
  };
  const frames: TuiState[] = [];
  let quit = false;
  const tui = createTui({
    args: { url: URL_, token: "t", refreshMs: 30_000 },
    api,
    writeApi,
    draw: (state) => frames.push(state),
    quit: () => (quit = true),
  });

  await tui.refresh();
  assert.equal(tui.state().providers.length, 3);
  await tui.press({ name: "enter" });
  assert.deepEqual(api.calls.slice(1), ["/history?provider=github&days=90", "/incidents?provider=github&page=1&pageSize=5"]);
  assert.equal(tui.state().detail?.history?.buckets.length, 1);

  await tui.press(char("m"));
  await tui.press(char("y"));
  assert.deepEqual(sent, ["POST /providers/github/mute"]);
  assert.match(render(tui.state(), ctx())[22] ?? "", /github/);
  assert.equal(api.calls.at(-1), "/status?", "a write is followed by a fresh read");

  refuse = true;
  await tui.press(char("u"));
  await tui.press(char("y"));
  assert.match(render(tui.state(), ctx())[22] ?? "", /scope/);

  await tui.press(char("q"));
  assert.equal(quit, true);
  assert.ok(frames.length > 5, "every step redraws");
});

test("an unreachable instance is a line on screen, not a crash", async () => {
  const tui = createTui({
    args: { url: URL_, token: "", refreshMs: 30_000 },
    api: {
      async get() {
        throw new Error("connect ECONNREFUSED");
      },
    },
    writeApi: { send: async () => assert.fail("no write without a token") },
    draw: () => {},
    quit: () => {},
  });
  await tui.refresh();
  assert.match(render(tui.state(), ctx())[22] ?? "", /cannot reach http:\/\/localhost:3000: connect ECONNREFUSED/);
});
