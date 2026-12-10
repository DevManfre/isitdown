import { SOURCE_LOCALE, t } from "../core/i18n/index.ts";
import { applySecretFiles } from "../core/secretEnv.ts";
import { main as runWatchCommand, WATCH_USAGE } from "./watch/run.ts";
import { DISCOVER_USAGE, main as runDiscoverCommand } from "./discover/run.ts";
import { IMPORT_USAGE, main as runImportCommand } from "./import/run.ts";
import { MCP_USAGE, main as runMcpCommand } from "./mcp/run.ts";
import { STATUS_USAGE, main as runStatusCommand } from "./status/run.ts";
import { DOCTOR_USAGE, main as runDoctorCommand } from "./doctor/run.ts";
import { INIT_USAGE, main as runInitCommand } from "./init/run.ts";

/**
 * `isitdown` — the terminal client (roadmap 17.7), a third entrypoint beside
 * Light and UI. It reads the UI edition's HTTP API; it never imports
 * `src/ui` itself (golden rule, `CLAUDE.md`) and carries no adapter, no
 * notifier, no state store of its own.
 *
 * Seven subcommands: `watch` reads an instance, and so does `mcp` (roadmap
 * 7.1), for an assistant rather than a person, `status` (roadmap 12.2),
 * once, for a script, and `doctor` (roadmap 12.5), for its housekeeping;
 * `discover` (roadmap 2.3) reads a project's files and `import` (roadmap 2.4)
 * another monitoring tool's export, and neither needs an instance at all;
 * `init` (roadmap 12.6) writes a Light edition's `config.yml` and `.env`.
 */
const USAGE = t(SOURCE_LOCALE, "cli.usage");

const [command, ...rest] = process.argv.slice(2);

// Roadmap 9.4: API_TOKEN_FILE / ISITDOWN_TOKEN_FILE, as on the server. A broken
// one exits 64 — a usage problem, never a code `status --exit-code` gives a
// meaning to.
try {
  applySecretFiles(process.env);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(64);
}

if (command === "watch") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(WATCH_USAGE);
    process.exit(0);
  }
  const code = await runWatchCommand(rest, process.env);
  process.exit(code);
}

if (command === "discover") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(DISCOVER_USAGE);
    process.exit(0);
  }
  process.exit(runDiscoverCommand(rest));
}

if (command === "import") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(IMPORT_USAGE);
    process.exit(0);
  }
  process.exit(runImportCommand(rest));
}

if (command === "mcp") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(MCP_USAGE);
    process.exit(0);
  }
  process.exit(await runMcpCommand(rest, process.env));
}

if (command === "status") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(STATUS_USAGE);
    process.exit(0);
  }
  process.exit(await runStatusCommand(rest, process.env));
}

if (command === "doctor") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(DOCTOR_USAGE);
    process.exit(0);
  }
  process.exit(await runDoctorCommand(rest, process.env));
}

if (command === "init") {
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(INIT_USAGE);
    process.exit(0);
  }
  process.exit(await runInitCommand(rest, process.env));
}

if (command === "--help" || command === "-h" || command === undefined) {
  process.stdout.write(USAGE);
  process.exit(command === undefined ? 2 : 0);
}

process.stderr.write(`${t(SOURCE_LOCALE, "cli.error.unknownCommand", { command: command ?? "" })}\n\n${USAGE}`);
process.exit(2);
