import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import { createReadApi, type ReadApi } from "../mcp/api.ts";
import { incidentPageSchema, providerHistorySchema } from "../mcp/schema.ts";
import { ArgsError } from "../watch/args.ts";
import { HttpStatusError } from "../watch/client.ts";
import type { Translate } from "../watch/watcher.ts";
import { createWriteApi, describeFailure, perform, type WriteApi } from "../write/run.ts";
import { parseTuiArgs, type TuiArgs } from "./args.ts";
import { render } from "./render.ts";
import { tuiStatusSchema } from "./schema.ts";
import { applyProviders, handleKey, initialState, type Effect, type Key, type TuiState } from "./state.ts";

const translate: Translate = (key, params) => t(SOURCE_LOCALE, key, params);

export const TUI_USAGE = translate("cli.tui.usage");

/** How many recent incidents the detail screen asks for — it shows five. */
const RECENT_INCIDENTS = 5;

const ENTER_SCREEN = "\x1b[?1049h\x1b[?25l";
const LEAVE_SCREEN = "\x1b[?25h\x1b[?1049l";
const HOME = "\x1b[H";
const CLEAR_LINE = "\x1b[K";

const SEQUENCES: Record<string, Key> = {
  "\x1b[A": { name: "up" },
  "\x1bOA": { name: "up" },
  "\x1b[B": { name: "down" },
  "\x1bOB": { name: "down" },
  "\x1b[D": { name: "escape" },
  "\x1bOD": { name: "escape" },
  "\x1b[C": { name: "enter" },
  "\x1bOC": { name: "enter" },
  "\x1b[5~": { name: "pageup" },
  "\x1b[6~": { name: "pagedown" },
  "\r": { name: "enter" },
  "\n": { name: "enter" },
  "\x7f": { name: "backspace" },
  "\b": { name: "backspace" },
  "\x03": { name: "ctrl-c" },
};

/**
 * Raw stdin bytes to keys. One read can carry several keys (a paste, a held
 * arrow), so it is split rather than matched whole; an escape sequence the
 * TUI does not know is dropped instead of typed into the filter as `[1;5A`.
 * ← and → move between the screens, the same as Esc and Enter.
 */
export function decodeKeys(data: string): Key[] {
  const keys: Key[] = [];
  let i = 0;
  while (i < data.length) {
    const known = Object.keys(SEQUENCES).find((sequence) => data.startsWith(sequence, i));
    if (known !== undefined) {
      keys.push(SEQUENCES[known] as Key);
      i += known.length;
      continue;
    }
    if (data[i] === "\x1b") {
      const unknown = /^(\[[0-9;]*[~A-Za-z]|O[A-Za-z])/.exec(data.slice(i + 1));
      if (unknown !== null) {
        i += 1 + unknown[0].length;
        continue;
      }
      keys.push({ name: "escape" });
      i += 1;
      continue;
    }
    const char = String.fromCodePoint(data.codePointAt(i) as number);
    if (char >= " ") keys.push({ name: "char", char });
    i += char.length;
  }
  return keys;
}

function describeReadError(error: unknown, url: string): string {
  if (error instanceof HttpStatusError && (error.status === 401 || error.status === 403)) {
    return translate("cli.watch.error.unauthorized", { url });
  }
  return translate("cli.watch.error.network", { url, reason: error instanceof Error ? error.message : String(error) });
}

export interface TuiDeps {
  args: TuiArgs;
  api: ReadApi;
  writeApi: WriteApi;
  draw(state: TuiState): void;
  quit(): void;
}

export interface Tui {
  press(key: Key): Promise<void>;
  refresh(): Promise<void>;
  state(): TuiState;
}

/**
 * The TUI's loop without the terminal: keys in, `draw` out, the network
 * behind `api` and `writeApi` — so a test drives it against a fake API the
 * way `run` drives it against stdin.
 */
export function createTui(deps: TuiDeps): Tui {
  const { args, api, writeApi } = deps;
  let state = initialState(args.token !== "");
  const set = (next: TuiState): void => {
    state = next;
    deps.draw(state);
  };

  async function refresh(): Promise<void> {
    try {
      const status = await api.get("/status", {}, tuiStatusSchema);
      set(applyProviders(state, status.providers));
    } catch (error) {
      set({ ...state, error: describeReadError(error, args.url) });
    }
  }

  async function open(providerId: string): Promise<void> {
    const still = (): boolean => state.view === "detail" && state.detail?.providerId === providerId;
    try {
      const [history, incidents] = await Promise.all([
        api.get("/history", { provider: providerId, days: 90 }, providerHistorySchema),
        api.get("/incidents", { provider: providerId, page: 1, pageSize: RECENT_INCIDENTS }, incidentPageSchema),
      ]);
      if (still() && state.detail !== null) {
        set({ ...state, detail: { ...state.detail, history, incidents: incidents.page.items, error: null } });
      }
    } catch (error) {
      if (still() && state.detail !== null) {
        set({ ...state, detail: { ...state.detail, error: describeReadError(error, args.url) } });
      }
    }
  }

  async function execute(effect: Effect): Promise<void> {
    switch (effect.type) {
      case "quit":
        deps.quit();
        return;
      case "refresh":
        await refresh();
        return;
      case "open":
        await open(effect.providerId);
        return;
      case "write": {
        let text: string;
        try {
          text = await perform(effect.action, writeApi);
        } catch (error) {
          text = describeFailure(error, { url: args.url, token: args.token, yes: true, action: effect.action });
        }
        set({ ...state, message: { text } });
        await refresh();
      }
    }
  }

  return {
    async press(key) {
      const step = handleKey(state, key);
      set(step.state);
      if (step.effect !== undefined) await execute(step.effect);
    },
    refresh,
    state: () => state,
  };
}

/**
 * The part that touches the real terminal: raw mode, the alternate screen,
 * resize, the refresh timer. Deliberately thin — everything it calls is
 * tested without a tty.
 */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let args: TuiArgs;
  try {
    args = parseTuiArgs(argv, env);
  } catch (error) {
    if (error instanceof ArgsError) {
      process.stderr.write(`${translate(error.key, error.params)}\n\n${TUI_USAGE}`);
      return 2;
    }
    throw error;
  }
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    process.stderr.write(`${translate("cli.tui.error.notTty")}\n`);
    return 2;
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  const color = stdout.hasColors?.() ?? false;
  let last: TuiState | null = null;
  const draw = (state: TuiState): void => {
    last = state;
    const lines = render(state, { url: args.url, columns: stdout.columns, rows: stdout.rows, translate, color });
    stdout.write(HOME + lines.map((line) => line + CLEAR_LINE).join("\n"));
  };

  return new Promise<number>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const onResize = (): void => {
      if (last !== null) draw(last);
    };
    const quit = (): void => {
      clearInterval(timer);
      stdin.off("data", onData);
      stdout.off("resize", onResize);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write(LEAVE_SCREEN);
      resolve(0);
    };
    const tui = createTui({
      args,
      api: createReadApi(args.url, args.token),
      writeApi: createWriteApi(args.url, args.token),
      draw,
      quit,
    });
    const onData = (data: Buffer): void => {
      for (const key of decodeKeys(data.toString("utf8"))) void tui.press(key);
    };

    stdout.write(ENTER_SCREEN);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
    stdout.on("resize", onResize);
    draw(tui.state());
    void tui.refresh();
    timer = setInterval(() => void tui.refresh(), args.refreshMs);
  });
}
