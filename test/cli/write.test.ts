import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseDuration, parseWriteArgs, type WriteCommand } from "../../src/cli/write/args.ts";
import { createWriteApi, EXIT, runWrite } from "../../src/cli/write/run.ts";
import { ArgsError } from "../../src/cli/watch/args.ts";

/**
 * Roadmap 12.1: `isitdown mute|unmute|poll|annotate` against a fake UI
 * edition that answers each route the way src/ui/routes does, and enforces
 * one scope per route the way src/ui/apiToken.ts does.
 */

interface Seen {
  method: string;
  url: string;
  body: unknown;
}

const SCOPES: Record<string, string> = {
  "POST /providers/github/mute": "mute",
  "DELETE /providers/github/mute": "mute",
  "POST /poll": "push",
  "POST /annotations": "annotations:write",
};

/** Tokens the fake knows: `all` holds every scope, `reader` only `read`. */
const TOKENS: Record<string, string[]> = { all: ["mute", "push", "annotations:write"], reader: ["read"] };

async function fakeInstance(): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const body: unknown = raw === "" ? undefined : JSON.parse(raw);
      seen.push({ method: req.method ?? "", url: req.url ?? "", body });
      const reply = (status: number, json: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
      const route = `${req.method} ${req.url}`;
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      if (token === undefined) return reply(401, { error: { message: "a token is required" } });
      if (!(TOKENS[token] ?? []).includes(SCOPES[route] ?? "admin")) return reply(403, { error: { message: "forbidden" } });
      if (route === "POST /providers/github/mute") return reply(200, { mutedUntil: "2026-12-11T12:00:00.000Z" });
      if (route === "DELETE /providers/github/mute") return reply(200, { mutedUntil: null });
      if (route === "POST /poll") {
        const one = (body as { provider?: string } | undefined)?.provider;
        if (one === "ghost") return reply(404, { error: { message: "no provider called ghost" } });
        return reply(200, { providers: one === undefined ? 12 : 1, failed: 0, changes: 1, startedAt: "x", finishedAt: "y" });
      }
      if (route === "POST /annotations") return reply(201, { id: 7, ...(body as object), createdAt: "z" });
      reply(404, { error: { message: "not found" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise((done) => server.close(() => done())) };
}

async function run(
  command: WriteCommand,
  argv: string[],
  options: { token?: string; interactive?: boolean; answer?: boolean } = {},
) {
  const fake = await fakeInstance();
  let out = "";
  let err = "";
  const questions: string[] = [];
  try {
    const args = parseWriteArgs(command, [...argv, "--url", fake.url], { ISITDOWN_TOKEN: options.token ?? "all" }, () => new Date("2026-12-11T10:00:00Z"));
    const code = await runWrite(args, {
      api: createWriteApi(args.url, args.token),
      interactive: options.interactive ?? false,
      confirm: async (question) => {
        questions.push(question);
        return options.answer ?? true;
      },
      out: (text) => (out += text),
      err: (text) => (err += text),
    });
    return { code, out, err, questions, seen: fake.seen };
  } finally {
    await fake.close();
  }
}

test("mute sends the duration in minutes, and says until when", async () => {
  const { code, out, seen } = await run("mute", ["github", "1h30m"]);
  assert.equal(code, EXIT.DONE);
  assert.deepEqual(seen, [{ method: "POST", url: "/providers/github/mute", body: { minutes: 90 } }]);
  assert.equal(out, "github muted until 2026-12-11T12:00:00.000Z\n");
});

test("mute with no duration leaves the server's two-hour default", async () => {
  const { seen } = await run("mute", ["github"]);
  assert.equal(seen[0]?.body, undefined);
});

test("unmute sends DELETE on the mute", async () => {
  const { code, out, seen } = await run("unmute", ["github"]);
  assert.equal(code, EXIT.DONE);
  assert.equal(seen[0]?.method, "DELETE");
  assert.equal(out, "github unmuted\n");
});

test("poll with no provider is the whole fleet; with one, that one alone", async () => {
  const all = await run("poll", []);
  assert.equal(all.seen[0]?.body, undefined);
  assert.equal(all.out, "12 providers polled: 0 failed, 1 changes\n");
  const one = await run("poll", ["github"]);
  assert.deepEqual(one.seen[0]?.body, { provider: "github" });
});

test("poll on a provider the instance does not have passes its reason on", async () => {
  const { code, err } = await run("poll", ["ghost"]);
  assert.equal(code, EXIT.FAILED);
  assert.equal(err, "the instance refused: no provider called ghost\n");
});

test("annotate sends the label, the provider and the moment", async () => {
  const { code, out, seen } = await run("annotate", ["deploy v3", "--provider", "github", "--at", "2026-12-11T09:30:00+01:00"]);
  assert.equal(code, EXIT.DONE);
  assert.deepEqual(seen[0]?.body, { at: "2026-12-11T08:30:00.000Z", label: "deploy v3", colour: "accent", providerId: "github" });
  assert.equal(out, "annotation #7 added at 2026-12-11T08:30:00.000Z\n");
  // No --at: now; no --provider: the whole fleet.
  const plain = await run("annotate", ["deploy v4"]);
  assert.deepEqual(plain.seen[0]?.body, { at: "2026-12-11T10:00:00.000Z", label: "deploy v4", colour: "accent" });
});

test("at a terminal it asks first, and a no changes nothing", async () => {
  const { code, err, questions, seen } = await run("mute", ["github", "2h"], { interactive: true, answer: false });
  assert.equal(code, EXIT.FAILED);
  assert.match(questions[0] ?? "", /^Mute github for 120 minutes on http:\/\/127\.0\.0\.1:\d+\? \[y\/N\] $/);
  assert.equal(err, "cancelled: nothing was changed\n");
  assert.deepEqual(seen, []);
});

test("a yes, or --yes, goes ahead; a script with no terminal is never asked", async () => {
  assert.equal((await run("poll", [], { interactive: true, answer: true })).seen.length, 1);
  const skipped = await run("poll", ["--yes"], { interactive: true, answer: false });
  assert.deepEqual(skipped.questions, []);
  assert.equal(skipped.code, EXIT.DONE);
  assert.deepEqual((await run("poll", [], { interactive: false, answer: false })).questions, []);
});

test("no token, or one without the scope, says which scope the command needs", async () => {
  const missing = await run("annotate", ["deploy"], { token: "" });
  assert.equal(missing.code, EXIT.FAILED);
  assert.match(missing.err, /asks for a token.*annotations:write scope/);
  const reader = await run("mute", ["github"], { token: "reader" });
  assert.equal(reader.code, EXIT.FAILED);
  assert.match(reader.err, /lacks the mute scope/);
  const poll = await run("poll", [], { token: "reader" });
  assert.match(poll.err, /lacks the push scope/);
});

test("an instance that cannot be reached is a failure with the reason", async () => {
  const fake = await fakeInstance();
  await fake.close();
  let err = "";
  const args = parseWriteArgs("poll", ["--url", fake.url], {});
  const code = await runWrite(args, {
    api: createWriteApi(args.url, args.token),
    interactive: false,
    confirm: async () => true,
    out: () => {},
    err: (text) => (err += text),
  });
  assert.equal(code, EXIT.FAILED);
  assert.match(err, /cannot reach http:\/\/127\.0\.0\.1:\d+: .*ECONNREFUSED/);
});

test("durations: minutes, hours, days, combined; nothing else", () => {
  assert.equal(parseDuration("45"), 45);
  assert.equal(parseDuration("90m"), 90);
  assert.equal(parseDuration("2h"), 120);
  assert.equal(parseDuration("1d"), 1440);
  assert.equal(parseDuration("1h30m"), 90);
  for (const bad of ["", "0", "0h", "soon", "2x", "h"]) assert.equal(parseDuration(bad), null, bad);
});

test("usage mistakes are refused before anything is sent", () => {
  const cases: [WriteCommand, string[], string][] = [
    ["mute", [], "cli.write.error.missingProvider"],
    ["mute", ["github", "soon"], "cli.write.error.invalidDuration"],
    ["mute", ["github", "2h", "extra"], "cli.write.error.unexpected"],
    ["unmute", [], "cli.write.error.missingProvider"],
    ["annotate", [], "cli.write.error.missingLabel"],
    ["annotate", ["x", "--at", "yesterday-ish"], "cli.write.error.invalidAt"],
    ["poll", ["--provider", "github"], "cli.error.unknownOption"],
    ["poll", ["--url"], "cli.error.missingValue"],
    ["poll", ["--url", "not a url"], "cli.error.invalidUrl"],
  ];
  for (const [command, argv, key] of cases) {
    assert.throws(() => parseWriteArgs(command, argv, {}), (error: unknown) => error instanceof ArgsError && error.key === key, `${command} ${argv.join(" ")}`);
  }
});
