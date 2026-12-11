import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { CATALOG, type CatalogEntry } from "../../adapters/catalog.ts";
import { detectAdapter, originOf, type Detection } from "../../adapters/detect.ts";
import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import { ArgsError } from "../watch/args.ts";
import { INIT_CHANNELS, type InitChannel } from "./channels.ts";
import { idFromHost, renderConfig, renderEnv, type InitService } from "./files.ts";

type Translate = (key: string, params?: Record<string, string | number>) => string;
const translate: Translate = (key, params) => t(SOURCE_LOCALE, key, params);

export const INIT_USAGE = translate("cli.init.usage");

/** 0: files written, check passed, test sent or skipped. 1: cancelled, or the check or the test failed. */
export const EXIT = { DONE: 0, FAILED: 1, USAGE: 64 } as const;

/** How many catalog matches one search lists: enough to find it, few enough to read. */
const MAX_MATCHES = 10;
const DETECT_TIMEOUT_MS = 10_000;

/** The `check` command's verdict, reduced to what the wizard prints. */
export interface VerifyResult {
  ok: boolean;
  findings: { level: "error" | "warning"; message: string }[];
}

export interface InitDeps {
  /** One answer per prompt; the end of the input cancels the wizard. */
  answers: AsyncIterator<string>;
  out(text: string): void;
  dir: string;
  env: NodeJS.ProcessEnv;
  detect(url: string): Promise<Detection>;
  /** The Light edition's own `check`, on the files just written. */
  verify(configPath: string, env: NodeJS.ProcessEnv): Promise<VerifyResult>;
  /** One test message through the channel just configured. */
  sendTest(configPath: string, env: NodeJS.ProcessEnv): Promise<{ ok: boolean; error?: string | undefined }>;
}

class Cancelled extends Error {}

export function parseInitArgs(argv: readonly string[]): { dir: string } {
  let dir = ".";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg !== "--dir") throw new ArgsError("cli.error.unknownOption", { option: arg });
    const value = argv[i + 1];
    if (value === undefined) throw new ArgsError("cli.error.missingValue", { option: arg });
    dir = value;
    i++;
  }
  return { dir };
}

/** Catalog entries whose name or id contains the query, best (prefix) matches first. */
export function searchCatalog(query: string, catalog: readonly CatalogEntry[] = CATALOG): CatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const hits = catalog.filter((entry) => entry.name.toLowerCase().includes(needle) || entry.id.includes(needle));
  const rank = (entry: CatalogEntry): number => (entry.name.toLowerCase().startsWith(needle) || entry.id.startsWith(needle) ? 0 : 1);
  return hits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, MAX_MATCHES);
}

/** Something to detect rather than search: a scheme, or a dotted host. */
const looksLikeUrl = (input: string): boolean => /^https?:\/\//i.test(input) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(input);

/**
 * `isitdown init` (roadmap 12.6): three questions instead of a YAML file.
 * Providers from the bundled catalog or any status page URL, one channel and
 * its credentials, then `config.yml` and `.env` — checked with the Light
 * edition's own `check`, and proven with a test message.
 *
 * Nothing is written until every question is answered, and an existing file
 * is replaced only after a yes: a wizard cancelled halfway leaves the folder
 * as it found it.
 */
export async function runInit(deps: InitDeps): Promise<number> {
  const ask = async (prompt: string): Promise<string> => {
    deps.out(prompt);
    const next = await deps.answers.next();
    if (next.done === true) throw new Cancelled();
    return next.value.trim();
  };
  const yes = async (prompt: string, byDefault: boolean): Promise<boolean> => {
    const answer = (await ask(prompt)).toLowerCase();
    return answer === "" ? byDefault : answer.startsWith("y") || answer.startsWith("s");
  };

  try {
    deps.out(`${translate("cli.init.intro")}\n\n`);
    const services = await askProviders(ask, deps);
    const channel = await askChannel(ask, deps);
    const secrets = new Map<string, string>();
    for (const field of channel.fields) {
      let value = "";
      while (value === "") value = await ask(`${translate(field.prompt)} (${field.env})> `);
      secrets.set(field.env, value);
    }

    const dir = resolve(deps.dir);
    const configPath = join(dir, "config.yml");
    const envPath = join(dir, ".env");
    for (const path of [configPath, envPath]) {
      if (existsSync(path) && !(await yes(`${translate("cli.init.overwrite", { path })} [y/N] `, false))) {
        deps.out(`${translate("cli.init.nothingWritten")}\n`);
        return EXIT.FAILED;
      }
    }
    writeFileSync(configPath, renderConfig(services, channel));
    // `mode` only applies when the file is created; chmod covers the overwrite.
    writeFileSync(envPath, renderEnv(secrets), { mode: 0o600 });
    chmodSync(envPath, 0o600);
    deps.out(`\n${translate("cli.init.written", { config: configPath, env: envPath })}\n`);

    const env = { ...deps.env, ...Object.fromEntries(secrets) };
    const report = await deps.verify(configPath, env);
    for (const finding of report.findings) deps.out(`  ${finding.level === "error" ? "✗" : "!"} ${finding.message}\n`);
    if (!report.ok) {
      deps.out(`${translate("cli.init.checkFailed")}\n`);
      return EXIT.FAILED;
    }
    deps.out(`✓ ${translate("cli.init.checkPassed")}\n`);

    if (await yes(`${translate("cli.init.testPrompt", { channel: translate(channel.label) })} [Y/n] `, true)) {
      const sent = await deps.sendTest(configPath, env);
      if (!sent.ok) {
        deps.out(`✗ ${translate("cli.init.testFailed", { error: sent.error ?? "" })}\n`);
        return EXIT.FAILED;
      }
      deps.out(`✓ ${translate("cli.init.testSent")}\n`);
    }
    deps.out(`\n${translate("cli.init.next")}\n`);
    return EXIT.DONE;
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error;
    deps.out(`\n${translate("cli.init.cancelled")}\n`);
    return EXIT.FAILED;
  }
}

async function askProviders(ask: (prompt: string) => Promise<string>, deps: InitDeps): Promise<InitService[]> {
  const chosen: InitService[] = [];
  deps.out(`${translate("cli.init.providers.intro", { count: CATALOG.length })}\n`);
  for (;;) {
    const input = await ask(`${translate("cli.init.providers.prompt", { count: chosen.length })}> `);
    if (input === "") {
      if (chosen.length > 0) return chosen;
      deps.out(`  ${translate("cli.init.providers.atLeastOne")}\n`);
      continue;
    }
    const add = (service: InitService): void => {
      if (chosen.some((existing) => existing.id === service.id || existing.baseUrl === service.baseUrl)) {
        deps.out(`  ${translate("cli.init.providers.already", { name: service.name })}\n`);
        return;
      }
      chosen.push(service);
      deps.out(`  + ${service.name} (${service.id})\n`);
    };

    if (looksLikeUrl(input)) {
      let origin: string;
      try {
        origin = originOf(input);
      } catch {
        deps.out(`  ${translate("cli.init.providers.notUrl", { input })}\n`);
        continue;
      }
      const known = CATALOG.find((entry) => originOf(entry.baseUrl) === origin);
      if (known !== undefined) {
        add(known);
        continue;
      }
      deps.out(`  ${translate("cli.init.providers.detecting", { origin })}\n`);
      const detection = await deps.detect(input).catch(() => null);
      if (detection?.adapter == null || detection.baseUrl === null) {
        deps.out(`  ${translate("cli.init.providers.undetected", { origin })}\n`);
        continue;
      }
      const host = new URL(detection.baseUrl).hostname;
      add({ id: idFromHost(host, new Set(chosen.map((service) => service.id))), name: host, adapter: detection.adapter, baseUrl: detection.baseUrl });
      continue;
    }

    const matches = searchCatalog(input);
    if (matches.length === 0) {
      deps.out(`  ${translate("cli.init.providers.noMatch", { query: input })}\n`);
      continue;
    }
    matches.forEach((entry, index) => deps.out(`  ${String(index + 1).padStart(2)}  ${entry.name} (${entry.id})\n`));
    const picks = await ask(`${translate("cli.init.providers.pick")}> `);
    for (const pick of picks.split(/[\s,]+/).filter((part) => part !== "")) {
      const entry = matches[Number(pick) - 1];
      if (entry === undefined || !/^\d+$/.test(pick)) deps.out(`  ${translate("cli.init.providers.badPick", { pick })}\n`);
      else add(entry);
    }
  }
}

async function askChannel(ask: (prompt: string) => Promise<string>, deps: InitDeps): Promise<InitChannel> {
  deps.out(`\n${translate("cli.init.channel.intro")}\n`);
  INIT_CHANNELS.forEach((channel, index) => deps.out(`  ${index + 1}  ${translate(channel.label)}\n`));
  deps.out(`  ${translate("cli.init.channel.others")}\n`);
  for (;;) {
    const answer = await ask(`${translate("cli.init.channel.prompt", { max: INIT_CHANNELS.length })}> `);
    const channel = /^\d+$/.test(answer) ? INIT_CHANNELS[Number(answer) - 1] : INIT_CHANNELS.find((entry) => entry.id === answer.toLowerCase());
    if (channel !== undefined) return channel;
  }
}

/** The production wiring: stdin, the real detection, the Light edition's check and dispatcher. */
export async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let dir: string;
  try {
    ({ dir } = parseInitArgs(argv));
  } catch (error) {
    if (error instanceof ArgsError) {
      process.stderr.write(`${translate(error.key, error.params)}\n\n${INIT_USAGE}`);
      return EXIT.USAGE;
    }
    throw error;
  }
  const lines = createInterface({ input: process.stdin, terminal: false });
  try {
    return await runInit({
      answers: lines[Symbol.asyncIterator](),
      out: (text) => process.stdout.write(text),
      dir,
      env,
      detect: (url) => detectAdapter(url, { timeoutMs: DETECT_TIMEOUT_MS }),
      verify: verifyWithCheck,
      sendTest: sendTestMessage,
    });
  } finally {
    lines.close();
  }
}

/** The `check` command's own engine (roadmap 6.12), offline. */
export async function verifyWithCheck(configPath: string, env: NodeJS.ProcessEnv): Promise<VerifyResult> {
  const { checkConfig } = await import("../../light/config/checkConfig.ts");
  const report = await checkConfig({ path: configPath, env });
  return { ok: report.ok, findings: report.findings };
}

/**
 * Through the dispatcher's `sendTest`, the one gate every outbound message
 * passes — the same path the dashboard's "send test" button takes.
 */
export async function sendTestMessage(configPath: string, env: NodeJS.ProcessEnv): Promise<{ ok: boolean; error?: string | undefined }> {
  const [{ inspectConfig }, { buildNotifiers }, { createDispatcher }, { createLogger }] = await Promise.all([
    import("../../light/config/loadConfig.ts"),
    import("../../notifiers/index.ts"),
    import("../../core/notificationDispatcher.ts"),
    import("../../core/logger.ts"),
  ]);
  const { config, problems } = await inspectConfig(configPath, env);
  if (config === null) return { ok: false, error: problems.join("; ") };
  const [notifier] = buildNotifiers(config.channels);
  const [service] = config.services;
  if (notifier === undefined || service === undefined) return { ok: false, error: translate("cli.init.testNothing") };
  const record = await createDispatcher({ logger: createLogger("error", () => {}) }).sendTest(notifier, service, config.locale);
  return { ok: record.ok, error: record.error };
}
