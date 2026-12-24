import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import vm from "node:vm";
import type { NotificationPayload, StatusChange } from "../../src/core/types.ts";
import { signBody } from "../../src/notifiers/webhook.notifier.ts";
import { webhookEvent } from "../../src/notifiers/webhookEvent.ts";
import { withServer } from "../helpers/localServer.ts";

/**
 * The ticketing recipes' scripts (roadmap 7.4, docs/recipes/ticketing.md), run
 * as they ship against stand-ins for ServiceNow and GitLab, on bodies built by
 * the webhook channel's own code.
 */
const EXAMPLES = join(import.meta.dirname, "..", "..", "examples", "ticketing");

function bodyOf(kind: StatusChange["kind"], extra: Partial<StatusChange> = {}): string {
  const change: StatusChange = {
    kind,
    providerId: "github",
    currentStatus: "major_outage",
    incident: { id: "abc", name: "API errors", impact: "major", status: "investigating", updatedAt: "2026-12-01T10:00:00Z" },
    at: "2026-12-01T10:00:00Z",
    ...extra,
  };
  const payload = {
    change,
    service: { id: "github", name: "GitHub", statusUrl: "https://www.githubstatus.com" },
    locale: "en",
  } as NotificationPayload;
  return JSON.stringify(webhookEvent(payload, `🔴 GitHub — ${kind}`));
}

type Row = Record<string, unknown>;

/** Runs the ServiceNow resource once over `table`, answering its status. */
async function servicenow(table: Row[], body: string, opts: { secret?: string; timestamp?: string } = {}): Promise<number> {
  const script = await readFile(join(EXAMPLES, "servicenow-resource.js"), "utf8");
  const timestamp = opts.timestamp ?? new Date().toISOString();
  const headers: Record<string, string> = {
    "X-IsItDown-Timestamp": timestamp,
    "X-IsItDown-Signature": signBody(opts.secret ?? "s3cret", timestamp, body),
  };
  let status = 0;
  class GlideRecord {
    [field: string]: unknown;
    #key = "";
    #row: Row | undefined;
    addQuery(_field: string, value: string) { this.#key = value; }
    addActiveQuery() {}
    query() { this.#row = table.find((row) => row["correlation_id"] === this.#key && row["state"] !== 6); }
    next() { return this.#row !== undefined; }
    initialize() {}
    insert() { table.push({ ...this }); }
    update() { Object.assign(this.#row!, this); }
  }
  vm.runInNewContext(script, {
    request: { body: { dataString: body }, getHeader: (name: string) => headers[name] },
    response: { setStatus: (code: number) => { status = code; }, setBody: () => {} },
    gs: { getProperty: () => "s3cret" },
    GlideStringUtil: { base64Encode: (text: string) => Buffer.from(text).toString("base64") },
    GlideCertificateEncryption: class {
      generateMac(key: string, algorithm: string, data: string) {
        assert.equal(algorithm, "HmacSHA256");
        return createHmac("sha256", Buffer.from(key, "base64")).update(data).digest("base64");
      }
    },
    GlideRecord,
  });
  return status;
}

test("servicenow: one ticket per incident, from opened to resolved", async () => {
  const table: Row[] = [];
  assert.equal(await servicenow(table, bodyOf("incident_opened")), 201);
  assert.equal(await servicenow(table, bodyOf("incident_updated")), 200);
  assert.equal(table.length, 1);
  assert.equal(table[0]?.["correlation_id"], "isitdown/github/incident/abc");
  assert.equal(table[0]?.["short_description"], "GitHub: API errors");
  assert.equal(table[0]?.["impact"], 1);
  assert.equal(table[0]?.["work_notes"], "🔴 GitHub — incident_updated");
  assert.equal(await servicenow(table, bodyOf("incident_resolved", { currentStatus: "operational" })), 200);
  assert.equal(table[0]?.["state"], 6);
});

test("servicenow: a wrong secret or an old request is refused, a drill and a plain status change ignored", async () => {
  const table: Row[] = [];
  assert.equal(await servicenow(table, bodyOf("incident_opened"), { secret: "other" }), 401);
  assert.equal(await servicenow(table, bodyOf("incident_opened"), { timestamp: "2026-01-01T00:00:00.000Z" }), 401);
  assert.equal(await servicenow(table, bodyOf("incident_opened"), { timestamp: "nonsense" }), 401);
  assert.equal(await servicenow(table, bodyOf("incident_opened", { drill: true })), 200);
  assert.equal(await servicenow(table, bodyOf("status_change", { incident: undefined })), 200);
  assert.deepEqual(table, []);
});

test("gitlab: one issue per incident, from opened to resolved", async () => {
  interface Issue { iid: number; title: string; description: string; labels: string; state: string; notes: string[] }
  const issues: Issue[] = [];
  const tokens = new Set<unknown>();
  await withServer(
    (req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        tokens.add(req.headers["private-token"]);
        const url = new URL(req.url ?? "", "http://gitlab");
        const body = raw === "" ? {} : (JSON.parse(raw) as Record<string, string>);
        const issue = issues.find((entry) => url.pathname.includes(`/issues/${entry.iid}`));
        let answer: unknown = {};
        if (req.method === "GET") {
          const search = url.searchParams.get("search") ?? "";
          answer = issues.filter((entry) => entry.state === "opened" && entry.description.includes(search));
        } else if (issue === undefined) {
          const created = { iid: issues.length + 1, state: "opened", notes: [], ...body } as unknown as Issue;
          issues.push(created);
          answer = created;
        } else if (url.pathname.endsWith("/notes")) issue.notes.push(body["body"] ?? "");
        else if (body["state_event"] === "close") issue.state = "closed";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(answer));
      });
    },
    async (base) => {
      const file = join(await mkdtemp(join(tmpdir(), "isitdown-gitlab-")), "payload");
      const run = async (body: string): Promise<string> => {
        await writeFile(file, body);
        const { stdout } = await promisify(execFile)(process.execPath, [join(EXAMPLES, "gitlab-issue.mjs")], {
          env: { TRIGGER_PAYLOAD: file, CI_API_V4_URL: `${base}/api/v4`, CI_PROJECT_ID: "7", ISITDOWN_GITLAB_TOKEN: "t" },
        });
        return stdout.trim();
      };
      assert.equal(await run(bodyOf("status_change", { incident: undefined })), "ignored: status_change");
      assert.equal(await run(bodyOf("incident_opened", { drill: true })), "ignored: incident_opened");
      assert.equal(await run(bodyOf("incident_opened")), "opened #1");
      assert.equal(await run(bodyOf("incident_updated")), "commented on #1");
      assert.equal(await run(bodyOf("incident_resolved")), "closed #1");
      assert.equal(await run(bodyOf("incident_resolved")), "nothing open");
    },
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.title, "GitHub: API errors");
  assert.equal(issues[0]?.labels, "isitdown");
  assert.equal(issues[0]?.state, "closed");
  assert.equal(issues[0]?.notes.length, 2);
  assert.deepEqual([...tokens], ["t"]);
});
