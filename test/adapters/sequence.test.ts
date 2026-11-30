import { test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  extractValue,
  noteFromOutcome,
  sequenceAdapter,
  sequenceConfig,
  severityFromOutcome,
} from "../../src/adapters/sequence.adapter.ts";
import type { FetchContext, ReadingNote, ServiceRef } from "../../src/core/adapter.interface.ts";
import { withDeadServer, withServer } from "../helpers/localServer.ts";
import { runAdapterContract } from "./adapter.contract.ts";

const ctx: FetchContext = { timeoutMs: 2000 };

const login: Record<string, string> = {
  "step1.method": "POST",
  "step1.path": "/login",
  "step1.body": '{"user":"probe","password":"hunter2"}',
  "step1.extract": "token=json:data.token",
  "step2.path": "/me",
  "step2.header.Authorization": "Bearer {{token}}",
};

const service = (options: Record<string, string> = login, baseUrl = "http://api.example.com"): ServiceRef => ({
  id: "my-api",
  name: "My API",
  baseUrl,
  options,
});

runAdapterContract("sequence", () => ({
  adapter: sequenceAdapter,
  service: (baseUrl) => service({ "step1.path": "/a", "step2.path": "/", expectBody: "ok" }, baseUrl),
  ok: { "/a": "ok", "/": "ok" },
  degraded: { "/a": "ok", "/": "ok" },
  subject: "response",
}));

/** The service the options above describe: log in for a token, then spend it. */
function api(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    if (req.method === "POST" && req.url === "/login") {
      const ok = Buffer.concat(chunks).toString().includes("hunter2");
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json", "set-cookie": "sid=s3ssion; Path=/; HttpOnly" });
      res.end(ok ? JSON.stringify({ data: { token: "tok-123" } }) : "{}");
    } else if (req.url === "/me") {
      const authorised = req.headers.authorization === "Bearer tok-123" && req.headers.cookie === "sid=s3ssion";
      res.writeHead(authorised ? 200 : 401).end(authorised ? "welcome" : "no");
    } else {
      res.writeHead(404).end();
    }
  });
}

test("the value one step extracts is spent by the next, with the cookie it was given", async () => {
  await withServer(api, async (baseUrl) => {
    const status = await sequenceAdapter.fetchStatus(service(login, baseUrl), ctx);
    assert.equal(status.overallStatus, "operational");
  });
});

test("a healthy sequence records one read and explains nothing", async () => {
  await withServer(api, async (baseUrl) => {
    const reads: number[] = [];
    const notes: ReadingNote[] = [];
    await sequenceAdapter.fetchStatus(service(login, baseUrl), {
      ...ctx,
      onRead: (read) => reads.push(read.latencyMs),
      onNote: (note) => notes.push(note),
    });
    assert.equal(reads.length, 1);
    assert.deepEqual(notes, []);
  });
});

test("a step the service refuses reads an outage naming the step, never the credential", async () => {
  await withServer(api, async (baseUrl) => {
    const notes: ReadingNote[] = [];
    const wrong = { ...login, "step1.body": '{"user":"probe","password":"nope"}' };
    const status = await sequenceAdapter.fetchStatus(service(wrong, baseUrl), { ...ctx, onNote: (note) => notes.push(note) });
    assert.equal(status.overallStatus, "major_outage");
    assert.match(notes[0]?.text ?? "", /step 1 of 2: answered HTTP 401/);
    assert.doesNotMatch(notes[0]?.text ?? "", /nope|hunter2|tok-123/);
    assert.notEqual(notes[0]?.unreachable, true);
  });
});

test("the last step is the verdict: expectBody and expectStatus apply to it", async () => {
  await withServer(api, async (baseUrl) => {
    const wanted = await sequenceAdapter.fetchStatus(service({ ...login, expectBody: "welcome" }, baseUrl), ctx);
    assert.equal(wanted.overallStatus, "operational");
    const missing = await sequenceAdapter.fetchStatus(service({ ...login, expectBody: "goodbye" }, baseUrl), ctx);
    assert.equal(missing.overallStatus, "major_outage");
    const unexpected = await sequenceAdapter.fetchStatus(service({ ...login, "step2.expectStatus": "401" }, baseUrl), ctx);
    assert.equal(unexpected.overallStatus, "major_outage");
  });
});

test("a value the rule cannot find reads an outage, and says which rule", async () => {
  await withServer(api, async (baseUrl) => {
    const notes: ReadingNote[] = [];
    const status = await sequenceAdapter.fetchStatus(
      service({ ...login, "step1.extract": "token=json:data.missing" }, baseUrl),
      { ...ctx, onNote: (note) => notes.push(note) },
    );
    assert.equal(status.overallStatus, "major_outage");
    assert.match(notes[0]?.text ?? "", /json:data\.missing found no value for token/);
  });
});

test("an unreachable host reads an outage flagged as unanswered", async () => {
  await withDeadServer(async (baseUrl) => {
    const notes: ReadingNote[] = [];
    const status = await sequenceAdapter.fetchStatus(service(login, baseUrl), { ...ctx, onNote: (note) => notes.push(note) });
    assert.equal(status.overallStatus, "major_outage");
    assert.equal(notes[0]?.unreachable, true);
  });
});

test("an ${ENV} reference with nothing behind it is our configuration's fault, so it throws", async () => {
  await withServer(api, async (baseUrl) => {
    const options = { ...login, "step1.body": '{"password":"${ISITDOWN_TEST_UNSET_SECRET}"}' };
    await assert.rejects(sequenceAdapter.fetchStatus(service(options, baseUrl), ctx), /ISITDOWN_TEST_UNSET_SECRET/);
  });
});

test("an ${ENV} reference is resolved from the environment", async () => {
  process.env["ISITDOWN_TEST_SECRET"] = "hunter2";
  try {
    await withServer(api, async (baseUrl) => {
      const options = { ...login, "step1.body": '{"password":"${ISITDOWN_TEST_SECRET}"}' };
      assert.equal((await sequenceAdapter.fetchStatus(service(options, baseUrl), ctx)).overallStatus, "operational");
    });
  } finally {
    delete process.env["ISITDOWN_TEST_SECRET"];
  }
});

test("a slow sequence reads degraded, not down", () => {
  const config = sequenceConfig(service());
  assert.equal(severityFromOutcome({ ok: true, latencyMs: 900, lastStatus: 200 }, { ...config, slowMs: 500 }), "degraded");
  assert.equal(severityFromOutcome({ ok: true, latencyMs: 100, lastStatus: 200 }, { ...config, slowMs: 500 }), "operational");
});

test("the option surface throws on what is ours to fix", () => {
  assert.throws(() => sequenceConfig(service({ "step1.path": "/only" })), /at least 2 steps/);
  assert.throws(() => sequenceConfig(service({ "step1.path": "/a", "step3.path": "/c" })), /step2 is missing/);
  assert.throws(
    () => sequenceConfig(service({ "step1.path": "/a", "step2.path": "/b", "step3.path": "/c", "step4.path": "/d" })),
    /at most 3 steps/,
  );
  assert.throws(() => sequenceConfig(service({ ...login, "step1.method": "DELETE" })), /step1\.method DELETE/);
  assert.throws(() => sequenceConfig(service({ "step1.path": "/a", "step1.body": "x", "step2.path": "/b" })), /needs step1\.method POST/);
  assert.throws(() => sequenceConfig(service({ ...login, "step2.header.Authorization": "Bearer {{toekn}}" })), /\{\{toekn\}\}, which no earlier step extracts/);
  assert.throws(() => sequenceConfig(service({ ...login, "step1.extract": "token=cookie:sid" })), /step1\.extract line/);
  assert.throws(() => sequenceConfig(service({ ...login, "step1.extract": "token=regex:(" })), /does not compile/);
  assert.throws(() => sequenceConfig(service({ ...login, "step2.extract": "x=json:a" })), /last step/);
  assert.throws(() => sequenceConfig(service({ ...login, slowMs: "soon" })), /slowMs/);
});

test("validateOptions says it in one sentence without the adapter's own prefix", () => {
  assert.deepEqual(sequenceAdapter.validateOptions?.(login), []);
  assert.deepEqual(sequenceAdapter.validateOptions?.({}), ["needs at least 2 steps (step1.path, step2.path, …)"]);
});

test("extraction reads JSON paths with array indices, headers, and the first regex group", () => {
  const headers = new Headers({ "x-csrf": "abc" });
  const json = '{"data":{"items":[{"id":7}],"token":"t"}}';
  assert.equal(extractValue({ kind: "json", path: ["data", "token"] }, headers, json), "t");
  assert.equal(extractValue({ kind: "json", path: ["data", "items", "0", "id"] }, headers, json), "7");
  assert.equal(extractValue({ kind: "json", path: ["data", "nope"] }, headers, json), undefined);
  assert.equal(extractValue({ kind: "json", path: ["a"] }, headers, "<html>"), undefined);
  assert.equal(extractValue({ kind: "header", name: "x-csrf" }, headers, ""), "abc");
  assert.equal(extractValue({ kind: "regex", pattern: /name="csrf" value="([^"]+)"/ }, headers, '<input name="csrf" value="zz9">'), "zz9");
  assert.equal(extractValue({ kind: "regex", pattern: /\d+/ }, headers, "id 42"), "42");
});

const plain = (extra: Record<string, string> = {}): Record<string, string> => ({ "step1.path": "/a", "step2.path": "/b", ...extra });

test("the option surface: empty json paths, header names, absent and abnormal values", () => {
  assert.throws(() => sequenceConfig(service({ ...login, "step1.extract": "token=json:..." })), /empty json path/);
  assert.throws(() => sequenceConfig(service(plain({ "step1.header.": "x" }))), /has no header name/);
  assert.throws(() => sequenceConfig(service(plain({ followRedirects: "maybe" }))), /followRedirects must be yes or no, not "maybe"/);
  assert.throws(() => sequenceConfig(service(plain({ slowMs: "0" }))), /slowMs/);
  assert.throws(() => sequenceConfig(service(plain({ slowMs: "1.5" }))), /slowMs/);
  assert.throws(() => sequenceConfig(service(plain({ "step2.expectStatus": "banana" }))), /expectStatus|status/i);
  assert.throws(() => sequenceConfig(service({ ...login, "step2.path": "/me/{{missing}}" })), /\{\{missing\}\}/);
  assert.throws(() => sequenceConfig(service({ ...login, "step2.body": "{{missing}}", "step2.method": "POST" })), /\{\{missing\}\}/);
});

test("the option surface: defaults, header-name case folding, header and regex extraction rules", () => {
  const config = sequenceConfig(
    service(
      plain({
        "step1.header.X-Trace": "1",
        "step1.header.x-trace": "2",
        "step1.header.Accept": "text/html",
        "step1.extract": "csrf=header:X-Csrf\n\n  page = regex:id=(\\d+)  \nraw=regex:\\d+",
        "step1.method": "post",
        "step1.body": "a=b",
        "step1.expectStatus": "200,302",
        slowMs: " 750 ",
        followRedirects: "OFF",
        expectBody: " ok ",
        absentBody: "  ",
      }),
    ),
  );
  assert.equal(config.followRedirects, false);
  assert.equal(config.slowMs, 750);
  assert.equal(config.expectBody, "ok");
  assert.equal(config.absentBody, undefined);
  const [first, second] = config.steps;
  assert.equal(first?.method, "POST");
  assert.equal(first?.headers["x-trace"], "2", "a later header of the same name in another case replaces the earlier one");
  assert.equal(first?.headers["X-Trace"], undefined);
  assert.equal(first?.headers["Accept"], "text/html");
  assert.equal(first?.headers["accept"], undefined);
  assert.deepEqual(first?.extract.map((entry) => [entry.name, entry.rule]), [
    ["csrf", "header:X-Csrf"],
    ["page", "regex:id=(\\d+)"],
    ["raw", "regex:\\d+"],
  ]);
  assert.deepEqual(first?.accepted, [[200, 200], [302, 302]]);
  assert.equal(second?.method, "GET");
  assert.equal(second?.body, undefined);
  assert.deepEqual(second?.accepted, [[200, 299]]);
  assert.equal(sequenceConfig(service(plain())).followRedirects, true);
});

test("outcomes: a sequence over its slow threshold says so, a failed one names its step", async () => {
  const config = { ...sequenceConfig(service(plain())), slowMs: 500 };
  const slowNote = noteFromOutcome({ ok: true, latencyMs: 500, lastStatus: 200 }, config);
  assert.match(slowNote?.text ?? "", /took 500 ms, at or over the 500 ms threshold/);
  assert.equal(noteFromOutcome({ ok: true, latencyMs: 499, lastStatus: 200 }, config), null);
  assert.equal(noteFromOutcome({ ok: true, latencyMs: 9999, lastStatus: 200 }, { ...config, slowMs: undefined }), null);
  assert.equal(severityFromOutcome({ ok: true, latencyMs: 9999, lastStatus: 200 }, { ...config, slowMs: undefined }), "operational");
  assert.deepEqual(noteFromOutcome({ ok: false, step: 2, reason: "boom", unreachable: true }, config), {
    text: "step 2 of 2: boom",
    unreachable: true,
  });
});

test("a header, a form body, the cookie jar and a path variable all travel to the step that asks for them", async () => {
  const seen: { url: string | undefined; headers: IncomingMessage["headers"]; body: string }[] = [];
  await withServer(
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
        if (req.url === "/start") {
          res.writeHead(200, { "x-session": "abc", "set-cookie": ["a=1; Path=/", "bad", "=nope", "b=2"] });
          res.end("id=77 done");
        } else {
          res.writeHead(200).end("final");
        }
      });
    },
    async (baseUrl) => {
      const options = {
        "step1.path": "/start",
        "step1.extract": "session=header:x-session\nid=regex:id=(\\d+)",
        "step2.method": "POST",
        "step2.path": "/item/{{id}}",
        "step2.body": "s={{session}}",
        "step2.header.Cookie": "custom=1",
        absentBody: "forbidden",
      };
      assert.equal((await sequenceAdapter.fetchStatus(service(options, baseUrl), ctx)).overallStatus, "operational");
      // Without a custom Cookie header, the jar is replayed, and a JSON body is labelled as such.
      const jar = { ...options, "step2.header.Cookie": "", "step2.body": '{"s":"{{session}}"}' };
      delete (jar as Record<string, string>)["step2.header.Cookie"];
      assert.equal((await sequenceAdapter.fetchStatus(service(jar, baseUrl), ctx)).overallStatus, "operational");
    },
  );
  const first = seen[1];
  assert.equal(first?.url, "/item/77");
  assert.equal(first?.body, "s=abc");
  assert.equal(first?.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(first?.headers["cookie"], "custom=1", "an explicit Cookie header wins over the jar");
  const second = seen[3];
  assert.equal(second?.headers["cookie"], "a=1; b=2");
  assert.equal(second?.headers["content-type"], "application/json");
  assert.equal(second?.body, '{"s":"abc"}');
});

test("a body carrying a forbidden string, or too large to read, reads an outage naming why", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/forbidden") res.writeHead(200).end("this is forbidden");
      else if (req.url === "/huge") res.writeHead(200).end(Buffer.alloc(6 * 1024 * 1024, 97));
      else res.writeHead(200).end("ok");
    },
    async (baseUrl) => {
      const notes: ReadingNote[] = [];
      const run = async (options: Record<string, string>, timeoutMs = 2000) => {
        notes.length = 0;
        return sequenceAdapter.fetchStatus(service(options, baseUrl), { timeoutMs, onNote: (note) => notes.push(note) });
      };
      assert.equal((await run({ "step1.path": "/a", "step2.path": "/forbidden", absentBody: "forbidden" })).overallStatus, "major_outage");
      assert.match(notes[0]?.text ?? "", /carrying the forbidden "forbidden"/);
      assert.equal((await run({ "step1.path": "/a", "step2.path": "/a", absentBody: "missing" })).overallStatus, "operational");
      assert.equal((await run({ "step1.path": "/a", "step2.path": "/huge", expectBody: "x" })).overallStatus, "major_outage");
      assert.notEqual(notes[0]?.unreachable, true);
      assert.match(notes[0]?.text ?? "", /step 2 of 2/);
    },
  );
});

test("a step that starts after the deadline is reported as timed out, flagged unanswered", async () => {
  await withServer(
    (_req, res) => {
      setTimeout(() => res.writeHead(200).end("ok"), 60);
    },
    async (baseUrl) => {
      const notes: ReadingNote[] = [];
      const status = await sequenceAdapter.fetchStatus(service(plain(), baseUrl), { timeoutMs: 30, onNote: (note) => notes.push(note) });
      assert.equal(status.overallStatus, "major_outage");
      assert.equal(notes[0]?.unreachable, true);
      assert.match(notes[0]?.text ?? "", /step [12] of 2/);
    },
  );
});

test("a slow healthy sequence reads degraded and explains the threshold", async () => {
  await withServer(
    (_req, res) => {
      setTimeout(() => res.writeHead(200).end("ok"), 15);
    },
    async (baseUrl) => {
      const notes: ReadingNote[] = [];
      const status = await sequenceAdapter.fetchStatus(service(plain({ slowMs: "10" }), baseUrl), { timeoutMs: 2000, onNote: (note) => notes.push(note) });
      assert.equal(status.overallStatus, "degraded");
      assert.match(notes[0]?.text ?? "", /at or over the 10 ms threshold/);
    },
  );
});

test("extraction refuses empty and oversized values, and reads booleans and numbers as text", () => {
  const headers = new Headers();
  assert.equal(extractValue({ kind: "json", path: ["ok"] }, headers, '{"ok":true}'), "true");
  assert.equal(extractValue({ kind: "json", path: ["n"] }, headers, '{"n":0}'), "0");
  assert.equal(extractValue({ kind: "json", path: ["o"] }, headers, '{"o":{}}'), undefined);
  assert.equal(extractValue({ kind: "json", path: ["s", "x"] }, headers, '{"s":"str"}'), undefined);
  assert.equal(extractValue({ kind: "json", path: ["a"] }, headers, '{"a":null}'), undefined);
  assert.equal(extractValue({ kind: "json", path: ["a"] }, headers, '{"a":""}'), undefined);
  assert.equal(extractValue({ kind: "json", path: ["a"] }, headers, JSON.stringify({ a: "x".repeat(9000) })), undefined);
  assert.equal(extractValue({ kind: "header", name: "x-missing" }, headers, ""), undefined);
  assert.equal(extractValue({ kind: "regex", pattern: /zzz/ }, headers, "nothing"), undefined);
});
