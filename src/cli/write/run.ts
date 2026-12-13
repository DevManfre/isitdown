import { createInterface } from "node:readline";
import { z } from "zod";
import { SOURCE_LOCALE, t } from "../../core/i18n/index.ts";
import { apiErrorSchema } from "../mcp/schema.ts";
import { ArgsError } from "../watch/args.ts";
import { parseWriteArgs, type WriteAction, type WriteArgs, type WriteCommand } from "./args.ts";

/**
 * The commands that change an instance — roadmap 12.1.
 *
 * Separate from `watch`, `status` and `mcp` on purpose: those three have no
 * way to write, by construction (`ReadApi` is `GET` only), and stay that way.
 * Everything here goes through one function that can send a `POST` or a
 * `DELETE`, and every call asks first when a person is at the keyboard.
 *
 * Authorisation is the server's (roadmap 9.11): each command needs a token
 * with one scope — `mute`, `push` for a poll, `annotations:write` — and a 401
 * or 403 is turned into the sentence that says which.
 */

type Translate = (key: string, params?: Record<string, string | number>) => string;
const translate: Translate = (key, params) => t(SOURCE_LOCALE, key, params);

export const WRITE_USAGE = translate("cli.write.usage");

/** 0: done. 1: refused, unreachable, or declined at the prompt. */
export const EXIT = { DONE: 0, FAILED: 1, USAGE: 64 } as const;

/** The scope each command's route needs — `ROUTE_SCOPES` in src/ui/apiToken.ts. */
const SCOPE: Record<WriteCommand, string> = {
  mute: "mute",
  unmute: "mute",
  poll: "push",
  annotate: "annotations:write",
};

// The slice of each answer the CLI reads, validated like any other external input.
const mutedSchema = z.object({ mutedUntil: z.string() }).passthrough();
const unmutedSchema = z.object({ mutedUntil: z.null() }).passthrough();
const pollSchema = z.object({ providers: z.number(), failed: z.number(), changes: z.number() }).passthrough();
const annotationSchema = z.object({ id: z.number(), at: z.string(), label: z.string() }).passthrough();

export interface WriteApi {
  send<T extends z.ZodTypeAny>(method: "POST" | "DELETE", path: string, body: unknown, schema: T): Promise<z.infer<T>>;
}

/** A refusal the server explained, or a status it did not. */
export class WriteRefused extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, reason: string) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

export class Unreachable extends Error {}

export function createWriteApi(baseUrl: string, token: string): WriteApi {
  const auth: Record<string, string> = token === "" ? {} : { authorization: `Bearer ${token}` };
  return {
    async send(method, path, body, schema) {
      let response: Response;
      try {
        response = await fetch(new URL(path, baseUrl), {
          method,
          headers: { ...auth, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error);
        throw new Unreachable(cause);
      }
      const json: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const explained = apiErrorSchema.safeParse(json);
        throw new WriteRefused(response.status, explained.success ? explained.data.error.message : `${method} ${path} -> ${response.status}`);
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) throw new WriteRefused(response.status, `unexpected response: ${parsed.error.message}`);
      return parsed.data;
    },
  };
}

export interface WriteDeps {
  api: WriteApi;
  /** Whether a person can answer — stdin is a terminal. */
  interactive: boolean;
  confirm(question: string): Promise<boolean>;
  out(text: string): void;
  err(text: string): void;
}

const provider = (id: string): string => encodeURIComponent(id);

export function question(action: WriteAction, url: string): string {
  switch (action.command) {
    case "mute":
      return action.minutes === undefined
        ? translate("cli.write.confirm.muteDefault", { provider: action.provider, url })
        : translate("cli.write.confirm.mute", { provider: action.provider, minutes: action.minutes, url });
    case "unmute":
      return translate("cli.write.confirm.unmute", { provider: action.provider, url });
    case "poll":
      return action.provider === undefined
        ? translate("cli.write.confirm.pollAll", { url })
        : translate("cli.write.confirm.pollOne", { provider: action.provider, url });
    case "annotate":
      return translate("cli.write.confirm.annotate", { label: action.label, at: action.at, url });
  }
}

export async function perform(action: WriteAction, api: WriteApi): Promise<string> {
  switch (action.command) {
    case "mute": {
      const body = action.minutes === undefined ? undefined : { minutes: action.minutes };
      const { mutedUntil } = await api.send("POST", `/providers/${provider(action.provider)}/mute`, body, mutedSchema);
      return translate("cli.write.done.mute", { provider: action.provider, until: mutedUntil });
    }
    case "unmute":
      await api.send("DELETE", `/providers/${provider(action.provider)}/mute`, undefined, unmutedSchema);
      return translate("cli.write.done.unmute", { provider: action.provider });
    case "poll": {
      const body = action.provider === undefined ? undefined : { provider: action.provider };
      const summary = await api.send("POST", "/poll", body, pollSchema);
      return translate("cli.write.done.poll", { providers: summary.providers, failed: summary.failed, changes: summary.changes });
    }
    case "annotate": {
      const body = { at: action.at, label: action.label, colour: "accent", ...(action.provider === undefined ? {} : { providerId: action.provider }) };
      const created = await api.send("POST", "/annotations", body, annotationSchema);
      return translate("cli.write.done.annotate", { id: created.id, at: created.at });
    }
  }
}

export function describeFailure(error: unknown, args: WriteArgs): string {
  const scope = SCOPE[args.action.command];
  if (error instanceof Unreachable) return translate("cli.watch.error.network", { url: args.url, reason: error.message });
  if (error instanceof WriteRefused) {
    if (error.status === 401) return translate("cli.write.error.unauthorized", { scope });
    if (error.status === 403) return translate("cli.write.error.forbidden", { scope });
    return translate("cli.write.error.refused", { reason: error.reason });
  }
  return translate("cli.write.error.refused", { reason: error instanceof Error ? error.message : String(error) });
}

export async function runWrite(args: WriteArgs, deps: WriteDeps): Promise<number> {
  if (deps.interactive && !args.yes && !(await deps.confirm(`${question(args.action, args.url)} [y/N] `))) {
    deps.err(`${translate("cli.write.cancelled")}\n`);
    return EXIT.FAILED;
  }
  try {
    deps.out(`${await perform(args.action, deps.api)}\n`);
    return EXIT.DONE;
  } catch (error) {
    deps.err(`${describeFailure(error, args)}\n`);
    return EXIT.FAILED;
  }
}

/** The y/N question, on stderr so stdout stays the result alone. */
function askOnTerminal(text: string): Promise<boolean> {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    lines.question(text, (answer) => {
      lines.close();
      resolve(/^(y|yes)$/i.test(answer.trim()));
    });
    // Ctrl+D: no answer is a no.
    lines.once("close", () => resolve(false));
  });
}

export async function main(command: WriteCommand, argv: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  let args: WriteArgs;
  try {
    args = parseWriteArgs(command, argv, env);
  } catch (error) {
    if (error instanceof ArgsError) {
      process.stderr.write(`${translate(error.key, error.params)}\n\n${WRITE_USAGE}`);
      return EXIT.USAGE;
    }
    throw error;
  }
  return runWrite(args, {
    api: createWriteApi(args.url, args.token),
    interactive: process.stdin.isTTY === true,
    confirm: askOnTerminal,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}
