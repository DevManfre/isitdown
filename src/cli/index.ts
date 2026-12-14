/**
 * `isitdown` — the terminal client (roadmap 17.7), a third entrypoint beside
 * Light and UI. It reads the UI edition's HTTP API; it never imports
 * `src/ui` itself (golden rule, `CLAUDE.md`) and carries no adapter, no
 * notifier, no state store of its own.
 *
 * `watch` reads an instance, and so does `tui` (roadmap 12.4), browsed from
 * the keyboard, `mcp` (roadmap 7.1), for an
 * assistant rather than a person, `status` (roadmap 12.2), once, for a
 * script, `doctor` (roadmap 12.5), for its housekeeping, and `prompt`
 * (roadmap 12.3), for a shell prompt; `mute`, `unmute`, `poll` and `annotate`
 * (roadmap 12.1) are the only commands that write to one. `discover`
 * (roadmap 2.3) reads a project's files and `import` (roadmap 2.4) another
 * monitoring tool's export, and neither needs an instance at all; `init`
 * (roadmap 12.6) writes a Light edition's `config.yml` and `.env`; `history`
 * and `report` (roadmap 11.3) read a Light edition's transitions log.
 *
 * Every command is imported only when it is the one asked for: `prompt` runs
 * on every shell prompt, and loading zod, the MCP server and the adapter
 * catalog to print one character would be most of its time budget.
 */

const [command, ...rest] = process.argv.slice(2);
const help = rest.includes("--help") || rest.includes("-h");

// Roadmap 12.3: the prompt's fast path reads a cache file and nothing else —
// no i18n catalogs, no secret files (it never talks to the instance itself).
if (command === "prompt" && !help && !rest.includes("--refresh")) {
  const { printPrompt } = await import("./prompt/run.ts");
  const code = printPrompt(rest, process.env);
  // Null: flags it does not know — the full command below explains them.
  if (code !== null) process.exit(code);
}

const { SOURCE_LOCALE, t } = await import("../core/i18n/index.ts");
const { applySecretFiles } = await import("../core/secretEnv.ts");

// Roadmap 9.4: API_TOKEN_FILE / ISITDOWN_TOKEN_FILE, as on the server. A broken
// one exits 64 — a usage problem, never a code `status --exit-code` gives a
// meaning to.
try {
  applySecretFiles(process.env);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(64);
}

interface Command {
  usage: string;
  run(argv: readonly string[], env: NodeJS.ProcessEnv): number | Promise<number>;
}

const COMMANDS: Record<string, () => Promise<Command>> = {
  watch: async () => {
    const m = await import("./watch/run.ts");
    return { usage: m.WATCH_USAGE, run: m.main };
  },
  discover: async () => {
    const m = await import("./discover/run.ts");
    return { usage: m.DISCOVER_USAGE, run: (argv) => m.main(argv) };
  },
  import: async () => {
    const m = await import("./import/run.ts");
    return { usage: m.IMPORT_USAGE, run: (argv) => m.main(argv) };
  },
  mcp: async () => {
    const m = await import("./mcp/run.ts");
    return { usage: m.MCP_USAGE, run: m.main };
  },
  tui: async () => {
    const m = await import("./tui/run.ts");
    return { usage: m.TUI_USAGE, run: m.main };
  },
  status: async () => {
    const m = await import("./status/run.ts");
    return { usage: m.STATUS_USAGE, run: m.main };
  },
  doctor: async () => {
    const m = await import("./doctor/run.ts");
    return { usage: m.DOCTOR_USAGE, run: m.main };
  },
  init: async () => {
    const m = await import("./init/run.ts");
    return { usage: m.INIT_USAGE, run: m.main };
  },
  history: async () => {
    const m = await import("./history/run.ts");
    return { usage: m.HISTORY_USAGE, run: m.historyMain };
  },
  report: async () => {
    const m = await import("./history/run.ts");
    return { usage: m.REPORT_USAGE, run: m.reportMain };
  },
  prompt: async () => {
    const m = await import("./prompt/refresh.ts");
    return { usage: m.PROMPT_USAGE, run: m.main };
  },
};
for (const name of ["mute", "unmute", "poll", "annotate"] as const) {
  COMMANDS[name] = async () => {
    const m = await import("./write/run.ts");
    return { usage: m.WRITE_USAGE, run: (argv, env) => m.main(name, argv, env) };
  };
}

const USAGE = t(SOURCE_LOCALE, "cli.usage");
const load = command === undefined ? undefined : COMMANDS[command];

if (load !== undefined) {
  const chosen = await load();
  if (help) {
    process.stdout.write(chosen.usage);
    process.exit(0);
  }
  process.exit(await chosen.run(rest, process.env));
}

if (command === "--help" || command === "-h" || command === undefined) {
  process.stdout.write(USAGE);
  process.exit(command === undefined ? 2 : 0);
}

process.stderr.write(`${t(SOURCE_LOCALE, "cli.error.unknownCommand", { command: command ?? "" })}\n\n${USAGE}`);
process.exit(2);
