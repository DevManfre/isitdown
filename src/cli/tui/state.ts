import type { IncidentRow, ProviderHistory } from "../mcp/schema.ts";
import type { WriteAction } from "../write/args.ts";
import type { TuiProvider } from "./schema.ts";

/** The keys the TUI reacts to, already decoded from the raw bytes `run.ts` reads. */
export type Key =
  | { name: "up" | "down" | "enter" | "escape" | "backspace" | "ctrl-c" | "pageup" | "pagedown" }
  | { name: "char"; char: string };

export interface Detail {
  providerId: string;
  /** `null` while loading — the render says "loading", never an empty chart. */
  history: ProviderHistory | null;
  incidents: IncidentRow[] | null;
  error: string | null;
}

export interface TuiState {
  providers: TuiProvider[];
  /** False until the first `/status` answers, so an empty fleet and a slow one look different. */
  loaded: boolean;
  error: string | null;
  filter: string;
  editingFilter: boolean;
  /** Index into `visibleProviders(state)`, not into `providers`. */
  cursor: number;
  view: "list" | "detail";
  detail: Detail | null;
  /** A write waiting for its y/N. */
  pending: WriteAction | null;
  /** One line of feedback: a write's result or refusal (text), or the TUI's own (an i18n key). */
  message: Message | null;
  /** A token is set — the write keys are offered; the server still decides the scope. */
  canWrite: boolean;
}

export type Message = { key: string } | { text: string };

export type Effect =
  | { type: "quit" }
  | { type: "refresh" }
  | { type: "open"; providerId: string }
  | { type: "write"; action: WriteAction };

export interface Step {
  state: TuiState;
  effect?: Effect;
}

/** How far PgUp/PgDn jump in the list. */
export const PAGE = 10;

export function initialState(canWrite: boolean): TuiState {
  return {
    providers: [],
    loaded: false,
    error: null,
    filter: "",
    editingFilter: false,
    cursor: 0,
    view: "list",
    detail: null,
    pending: null,
    message: null,
    canWrite,
  };
}

/** The list as filtered — matched on name or id, case-insensitively. */
export function visibleProviders(state: TuiState): TuiProvider[] {
  const needle = state.filter.trim().toLowerCase();
  if (needle === "") return state.providers;
  return state.providers.filter(
    (provider) => provider.name.toLowerCase().includes(needle) || provider.id.toLowerCase().includes(needle),
  );
}

export function selectedProvider(state: TuiState): TuiProvider | undefined {
  if (state.view === "detail" && state.detail !== null) {
    return state.providers.find((provider) => provider.id === state.detail?.providerId);
  }
  return visibleProviders(state)[state.cursor];
}

const clamp = (value: number, length: number): number => Math.max(0, Math.min(value, length - 1));

/** A fresh `/status` replaces the fleet; the cursor stays on the provider it was on when that one still exists. */
export function applyProviders(state: TuiState, providers: TuiProvider[]): TuiState {
  const current = visibleProviders(state)[state.cursor]?.id;
  const next = { ...state, providers, loaded: true, error: null };
  const visible = visibleProviders(next);
  const kept = current === undefined ? -1 : visible.findIndex((provider) => provider.id === current);
  return { ...next, cursor: kept >= 0 ? kept : clamp(state.cursor, visible.length) };
}

function moveCursor(state: TuiState, delta: number): TuiState {
  return { ...state, cursor: clamp(state.cursor + delta, visibleProviders(state).length) };
}

function filterKey(state: TuiState, key: Key): Step {
  switch (key.name) {
    case "escape":
      return { state: { ...state, filter: "", editingFilter: false, cursor: 0 } };
    case "enter":
      return { state: { ...state, editingFilter: false } };
    case "backspace":
      return { state: { ...state, filter: state.filter.slice(0, -1), cursor: 0 } };
    case "char":
      return { state: { ...state, filter: state.filter + key.char, cursor: 0 } };
    default:
      return listKey({ ...state, editingFilter: false }, key);
  }
}

function listKey(state: TuiState, key: Key): Step {
  switch (key.name) {
    case "up":
      return { state: moveCursor(state, -1) };
    case "down":
      return { state: moveCursor(state, 1) };
    case "pageup":
      return { state: moveCursor(state, -PAGE) };
    case "pagedown":
      return { state: moveCursor(state, PAGE) };
    case "enter": {
      const provider = visibleProviders(state)[state.cursor];
      if (provider === undefined) return { state };
      const detail: Detail = { providerId: provider.id, history: null, incidents: null, error: null };
      return { state: { ...state, view: "detail", detail }, effect: { type: "open", providerId: provider.id } };
    }
    case "escape":
      return state.filter === "" ? { state } : { state: { ...state, filter: "", cursor: 0 } };
    case "char":
      switch (key.char) {
        case "k":
          return { state: moveCursor(state, -1) };
        case "j":
          return { state: moveCursor(state, 1) };
        case "/":
          return { state: { ...state, editingFilter: true } };
        case "r":
          return { state, effect: { type: "refresh" } };
        case "q":
          return { state, effect: { type: "quit" } };
        default:
          return writeKey(state, key.char, visibleProviders(state)[state.cursor]?.id);
      }
    default:
      return { state };
  }
}

/** `m`, `u` and `p` act on the provider under the cursor or on screen — after a y/N, like the write commands. */
function writeKey(state: TuiState, char: string, providerId: string | undefined): Step {
  if (providerId === undefined || (char !== "m" && char !== "u" && char !== "p")) return { state };
  if (!state.canWrite) return { state: { ...state, message: { key: "cli.tui.message.readOnly" } } };
  const action: WriteAction =
    char === "m"
      ? { command: "mute", provider: providerId }
      : char === "u"
        ? { command: "unmute", provider: providerId }
        : { command: "poll", provider: providerId };
  return { state: { ...state, pending: action, message: null } };
}

function detailKey(state: TuiState, key: Key): Step {
  switch (key.name) {
    case "escape":
    case "backspace":
      return { state: { ...state, view: "list", detail: null } };
    case "char":
      if (key.char === "q") return { state, effect: { type: "quit" } };
      if (key.char === "r" && state.detail !== null) {
        return { state, effect: { type: "open", providerId: state.detail.providerId } };
      }
      return writeKey(state, key.char, state.detail?.providerId);
    default:
      return { state };
  }
}

/**
 * The whole keyboard, as a pure function: what a key does to the state and
 * what it asks the outside world for. `run.ts` performs the effect; every
 * key's meaning is tested here, with no terminal.
 */
export function handleKey(state: TuiState, key: Key): Step {
  if (key.name === "ctrl-c") return { state, effect: { type: "quit" } };
  const cleared = state.message === null ? state : { ...state, message: null };
  if (state.pending !== null) {
    if (key.name === "char" && (key.char === "y" || key.char === "Y")) {
      return { state: { ...cleared, pending: null }, effect: { type: "write", action: state.pending } };
    }
    return { state: { ...cleared, pending: null, message: { key: "cli.tui.message.cancelled" } } };
  }
  if (state.editingFilter) return filterKey(cleared, key);
  return state.view === "list" ? listKey(cleared, key) : detailKey(cleared, key);
}
