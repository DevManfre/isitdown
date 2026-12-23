import { readFile } from "node:fs/promises";
import { LineCounter, parseDocument, type Document } from "yaml";
import { cadenceProblems } from "../../adapters/index.ts";
import { deliverySchema, pollingSchema } from "../../core/config.schema.ts";
import {
  CHANNEL_MESSAGE_KEYS,
  type ChannelConfig,
  type Recipient,
  type RuntimeConfig,
} from "../../core/configSource.interface.ts";
import { configureOutbound, parseAllowList, unusableAllowEntries } from "../../core/outboundPolicy.ts";
import { CATCH_ALL_RULE, type RoutingRule } from "../../core/routing.ts";
import { readSecretEnv } from "../../core/secretEnv.ts";
import { templateProblems } from "../../notifiers/template.ts";
import { DEFAULT_KEEP_MONTHS } from "../transitions.ts";
import { resolveIncludes, type Located } from "./include.ts";
import { fileConfigSchema, REQUIRED_CHANNEL_SETTINGS, type FileConfig } from "./schema.ts";

const ENV_REFERENCE = /\$\{([A-Z0-9_]+)\}/g;

/**
 * Reads `config.yml` into a RuntimeConfig.
 *
 * Every failure here is fatal by design: a container that starts with a
 * half-understood configuration is worse than one that refuses to start and says
 * why, because silent misconfiguration shows up as missing alerts.
 *
 * Secrets are never written in the file. `${VAR}` references are resolved from
 * the environment, and an unresolved reference is reported by variable name.
 */
/**
 * What the Light edition reads from its file: the shared runtime configuration
 * plus the settings only this edition has (roadmap 11.3's history).
 */
export interface LightConfig extends RuntimeConfig {
  history: { keep: number };
}

export async function loadConfig(path: string, env: NodeJS.ProcessEnv): Promise<LightConfig> {
  const { problems, config, egressAllow } = await inspectConfig(path, env);
  // The first problem is the one the container reports, exactly as it did when
  // each check threw where it stood. `check` prints the whole list instead.
  if (problems.length > 0 || config === null) {
    throw new Error(problems[0] ?? `config file ${path} could not be read`);
  }
  // Applied on every load, so an edited list takes effect on the next cycle
  // like the rest of the file.
  configureOutbound({ allow: parseAllowList(egressAllow.join(",")) });
  return config;
}

export interface ConfigInspection {
  /** Every problem found, in the order the loader would have thrown them. */
  problems: string[];
  /** Null when the file could not be read, parsed or validated at all. */
  config: LightConfig | null;
  /** `egress.allow`, as written; empty when absent or unreadable. */
  egressAllow: string[];
}

/**
 * The same reading as `loadConfig`, reporting every problem instead of the
 * first: an operator fixing a file wants the whole list, and the `check`
 * command (roadmap 6.12) exists to print it. Kept here rather than beside the
 * command so there is one definition of what a valid file is.
 */
export async function inspectConfig(path: string, env: NodeJS.ProcessEnv): Promise<ConfigInspection> {
  let raw: string;
  try {
    raw = await readConfigFile(path);
  } catch (error) {
    return { problems: [error instanceof Error ? error.message : String(error)], config: null, egressAllow: [] };
  }

  // Parsed as a document rather than straight to a value, so a schema problem
  // can say which line it is on (roadmap 11.2) — the reload log is read next
  // to the file, and "services.3.baseUrl" is a count where "line 41" is a place.
  const lines = new LineCounter();
  const parsed = parseDocument(raw, { lineCounter: lines });
  const syntaxError = parsed.errors[0];
  if (syntaxError !== undefined) {
    return {
      problems: [`config file ${path} is not valid YAML: ${syntaxError.message}`],
      config: null,
      egressAllow: [],
    };
  }
  // Roadmap 11.4: fragments named by `include:` are merged in before anything
  // else reads the document, so they are substituted and validated as one file.
  const included = await resolveIncludes(path, { name: path, document: parsed, lines }, parsed.toJS());
  if (included.problems.length > 0) return { problems: included.problems, config: null, egressAllow: [] };
  const document = included.value;

  const unresolved = new Map<string, string[]>();
  const substituted = substitute(document, env, [], unresolved);

  // Checked before validation: an unresolved reference leaves an empty string
  // behind, and the schema would then complain about the blank value rather than
  // about the variable that was never set. Channels are deferred until their
  // `enabled` flag is known, since a disabled channel needs no secret.
  const problems: string[] = [];
  for (const [dotted, names] of unresolved) {
    if (dotted.startsWith("notifications.")) continue;
    problems.push(
      `config file ${path}: ${dotted} references ${names.join(", ")}, which is not set in the environment`,
    );
  }

  const result = fileConfigSchema.safeParse(substituted);
  if (!result.success) {
    problems.push(
      `config file ${path} is invalid: ${result.error.issues
        .map((issue) => `${issue.path.join(".")}${whereIs(included.locate(issue.path), path)}: ${issue.message}`)
        .join("; ")}`,
    );
    return { problems, config: null, egressAllow: [] };
  }
  const file = result.data;
  const egressAllow = file.egress?.allow ?? [];
  for (const entry of unusableAllowEntries(parseAllowList(egressAllow.join(",")))) {
    problems.push(
      `config file ${path}: egress.allow entry "${entry}" is neither an address, a CIDR range nor a host name`,
    );
  }

  const seen = new Set<string>();
  for (const service of file.services) {
    if (seen.has(service.id)) {
      problems.push(`config file ${path} defines the service id "${service.id}" more than once`);
    }
    seen.add(service.id);
    for (const problem of cadenceProblems(service)) {
      problems.push(`config file ${path}: service "${service.id}": ${problem}`);
    }
  }

  const channels = buildChannels(file.notifications, unresolved, path, problems);

  const config: LightConfig = {
    polling: pollingSchema.parse({
      ...(file.pollIntervalMinutes === undefined ? {} : { intervalMinutes: file.pollIntervalMinutes }),
      ...(file.requestTimeoutSeconds === undefined ? {} : { requestTimeoutSeconds: file.requestTimeoutSeconds }),
      ...(file.maxRetries === undefined ? {} : { maxRetries: file.maxRetries }),
      ...(file.failureThreshold === undefined ? {} : { failureThreshold: file.failureThreshold }),
      ...(file.adaptivePolling === undefined ? {} : { adaptivePolling: file.adaptivePolling }),
      ...(file.adaptiveIntervalMinutes === undefined
        ? {}
        : { adaptiveIntervalMinutes: file.adaptiveIntervalMinutes }),
      ...(file.calmCeilingMinutes === undefined ? {} : { calmCeilingMinutes: file.calmCeilingMinutes }),
      ...(file.confirmSamples === undefined ? {} : { confirmSamples: file.confirmSamples }),
      ...(file.correlationThreshold === undefined
        ? {}
        : { correlationThreshold: file.correlationThreshold }),
      ...(file.correlationWindowMinutes === undefined
        ? {}
        : { correlationWindowMinutes: file.correlationWindowMinutes }),
    }),
    locale: file.locale ?? "en",
    services: file.services,
    channels,
    rules: buildRules(file, channels, path, problems),
    // Parsed through the shared schema even when the block is absent, so the
    // "everything off" defaults come from one place rather than being restated
    // as a literal here.
    delivery: deliverySchema.parse(file.delivery ?? {}),
    recipients: buildRecipients(file, channels, path, problems),
    ...(file.heartbeat === undefined ? {} : { heartbeat: file.heartbeat }),
    ...(file.kumaPush === undefined ? {} : { kumaPush: file.kumaPush }),
    history: { keep: file.history?.keep ?? DEFAULT_KEEP_MONTHS },
  };

  return { problems, config, egressAllow };
}

/**
 * The Light edition's `config.yml` is the complete truth for this edition, so a
 * rule naming a channel or provider absent from it is a typo — and a typo in a
 * routing rule shows up as alerts that never arrive, which is exactly the
 * failure this loader exists to refuse to start on.
 */
function buildRules(
  file: FileConfig,
  channels: ChannelConfig[],
  path: string,
  problems: string[],
): RoutingRule[] {
  if (file.routing === undefined || file.routing.length === 0) return [CATCH_ALL_RULE];

  const knownChannels = new Set(channels.map((channel) => channel.id));
  const knownProviders = new Set(file.services.map((service) => service.id));
  const knownGroups = new Set(file.services.flatMap((service) => (service.group === undefined ? [] : [service.group])));
  const knownTags = new Set(file.services.flatMap((service) => service.tags ?? []));
  // The schema accepts four target forms; each is a typo when nothing in
  // `services` answers to it — a group or tag no service carries, a component
  // of a provider the file does not define.
  const known = (target: string): boolean => {
    if (target === "*") return true;
    if (target.startsWith("group:")) return knownGroups.has(target.slice("group:".length));
    if (target.startsWith("tag:")) return knownTags.has(target.slice("tag:".length));
    return knownProviders.has(target.split("#")[0]!);
  };

  return file.routing.map((rule, index) => {
    if (!known(rule.provider)) {
      problems.push(
        `config file ${path}: routing rule ${index + 1} targets provider "${rule.provider}", which is not in services`,
      );
    }
    for (const channel of rule.channels) {
      if (channel === "*" || knownChannels.has(channel)) continue;
      problems.push(
        `config file ${path}: routing rule ${index + 1} targets channel "${channel}", which is not in notifications`,
      );
    }
    return rule;
  });
}

/**
 * A recipient naming a channel the file does not configure is the same typo a
 * routing rule's would be, refused for the same reason: its fallback would
 * silently be one channel shorter than the operator thinks.
 */
function buildRecipients(
  file: FileConfig,
  channels: ChannelConfig[],
  path: string,
  problems: string[],
): Recipient[] {
  const knownChannels = new Set(channels.map((channel) => channel.id));
  const recipients = file.recipients ?? [];
  for (const recipient of recipients) {
    for (const channel of recipient.channels) {
      if (knownChannels.has(channel)) continue;
      problems.push(
        `config file ${path}: recipient "${recipient.id}" names channel "${channel}", which is not in notifications`,
      );
    }
  }
  return recipients;
}

/**
 * " (line N)" for the deepest part of `path` the document actually has — a
 * missing key is reported on the line of the block it is missing from. Empty
 * when not even the first segment is there (a problem with the whole file).
 * A problem in an included fragment (roadmap 11.4) names the fragment too.
 */
function whereIs(located: Located, mainPath: string): string {
  const line = lineOf(located.source.document, located.source.lines, located.path);
  if (located.source.name === mainPath) return line === null ? "" : ` (line ${line})`;
  return line === null ? ` (in ${located.source.name})` : ` (in ${located.source.name}, line ${line})`;
}

function lineOf(document: Document, lines: LineCounter, path: readonly PropertyKey[]): number | null {
  for (let depth = path.length; depth > 0; depth--) {
    const node = document.getIn(path.slice(0, depth) as unknown[], true) as { range?: [number, number, number] } | undefined;
    if (node?.range !== undefined) return lines.linePos(node.range[0]).line;
  }
  return null;
}

async function readConfigFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`config file ${path} was not found — mount it or set CONFIG_PATH`);
    }
    throw error;
  }
}

type RawChannel = { enabled: boolean } & Record<string, unknown>;

function buildChannels(
  notifications: Record<string, RawChannel | undefined>,
  unresolved: Map<string, string[]>,
  path: string,
  problems: string[],
): ChannelConfig[] {
  const channels: ChannelConfig[] = [];

  for (const [id, raw] of Object.entries(notifications)) {
    if (raw === undefined) continue;
    const settings: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      // `locale` and `template` are channel fields, but they are not transport:
      // they say how the message reads, not where it goes. Kept out of
      // `settings` so a notifier factory is never handed a setting it has no
      // schema for (see `CHANNEL_MESSAGE_KEYS`).
      if (key === "enabled" || (CHANNEL_MESSAGE_KEYS as readonly string[]).includes(key)) continue;
      if (typeof value === "string") settings[key] = value;
    }

    const locale = typeof raw["locale"] === "string" ? raw["locale"] : undefined;
    const template = typeof raw["template"] === "string" ? raw["template"] : undefined;
    // Which tokens a template may name is `notifiers/template.ts`'s business,
    // and it is checked here rather than in the schema so the operator meets
    // it in the same list as every other problem with the file — a typo'd token
    // is a message that reads `{{provder}}` to whoever is being paged, and the
    // moment to catch it is before the container starts.
    if (template !== undefined) {
      for (const problem of templateProblems(template)) {
        problems.push(`config file ${path}: notifications.${id}.template — ${problem}`);
      }
    }

    if (raw.enabled) {
      for (const required of REQUIRED_CHANNEL_SETTINGS[id] ?? []) {
        if ((settings[required] ?? "") !== "") continue;
        const names = unresolved.get(`notifications.${id}.${required}`);
        problems.push(
          names === undefined
            ? `config file ${path}: the ${id} channel is enabled but ${required} is empty`
            : `config file ${path}: the ${id} channel is enabled but ${names.join(", ")} is not set in the environment`,
        );
      }
    }

    channels.push({
      id,
      enabled: raw.enabled,
      ...(locale === undefined ? {} : { locale }),
      ...(template === undefined ? {} : { template }),
      settings,
    });
  }

  return channels;
}

/**
 * Replaces `${VAR}` in every string of the document, recording where a reference
 * could not be resolved so the caller can name the variable rather than the
 * value it never saw.
 */
function substitute(
  value: unknown,
  env: NodeJS.ProcessEnv,
  path: string[],
  unresolved: Map<string, string[]>,
): unknown {
  if (typeof value === "string") {
    const missing: string[] = [];
    const replaced = value.replace(ENV_REFERENCE, (_match, name: string) => {
      // Roadmap 9.4: `${NAME}` also reads NAME_FILE; both set throws, readably.
      const resolved = readSecretEnv(name, env);
      if (resolved === undefined || resolved === "") {
        missing.push(name);
        return "";
      }
      return resolved;
    });
    if (missing.length > 0) unresolved.set(path.join("."), missing);
    return replaced;
  }

  if (Array.isArray(value)) {
    return value.map((entry, index) => substitute(entry, env, [...path, String(index)], unresolved));
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, substitute(entry, env, [...path, key], unresolved)]),
    );
  }

  return value;
}
