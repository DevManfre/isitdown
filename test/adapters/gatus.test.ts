import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGatus } from "../../src/adapters/import/gatus.ts";

/** Gatus conditions the fixture file does not exercise: bounds, operators, odd placeholders. */

const one = (yaml: string) => {
  const [candidate] = parseGatus(yaml);
  assert.ok(candidate, "one candidate expected");
  return candidate as unknown as {
    target?: Record<string, unknown>;
    skip?: string;
    detail?: string;
    notes: { code: string; detail?: string }[];
    intervalSeconds?: number;
    enabled: boolean;
    type: string;
  };
};

const withConditions = (...conditions: string[]) =>
  `endpoints:\n  - name: x\n    url: https://example.com\n    conditions:\n${conditions.map((c) => `      - '${c}'`).join("\n")}\n`;

const status = (...conditions: string[]) => one(withConditions(...conditions)).target?.["expectStatus"];

test("status bounds become one range, with the open end defaulting to the HTTP limits", () => {
  assert.equal(status("[STATUS] >= 200", "[STATUS] <= 299"), "200-299");
  assert.equal(status("[STATUS] > 199", "[STATUS] < 300"), "200-299");
  assert.equal(status("[STATUS] >= 300"), "300-599");
  assert.equal(status("[STATUS] < 400"), "100-399");
  assert.equal(status("[STATUS] <= 204"), "100-204");
});

test("exact status codes are deduplicated; mixing them with bounds drops the status conditions", () => {
  assert.equal(status("[STATUS] == 200", "[STATUS] == 200", "[STATUS] == 204"), "200,204");
  const mixed = one(withConditions("[STATUS] == 200", "[STATUS] >= 200"));
  assert.equal(mixed.target?.["expectStatus"], undefined);
  assert.equal(mixed.notes[0]?.code, "conditions-dropped");
  assert.match(mixed.notes[0]?.detail ?? "", /\[STATUS\] == 200; \[STATUS\] >= 200/);
});

test("conditions with no honest equivalent are named, never guessed", () => {
  const result = one(
    withConditions(
      "not a condition",
      "[STATUS] != 500",
      "[STATUS] == any(abc)",
      "[BODY] != pat(*error*)",
      "[BODY] == pat(*a*b*)",
      "[BODY] > 3",
      "[RESPONSE_TIME] < fast",
      "[RESPONSE_TIME] > 100",
      "[CERTIFICATE_EXPIRATION] > soon",
      "[CERTIFICATE_EXPIRATION] == 1d",
      "[CONNECTED] == false",
      "[IP] == 1.1.1.1",
    ),
  );
  assert.equal(result.target?.["absentBody"], "error");
  assert.equal(result.notes[0]?.code, "conditions-dropped");
  const detail = result.notes[0]?.detail ?? "";
  for (const dropped of [
    "not a condition",
    "[STATUS] != 500",
    "[STATUS] == any(abc)",
    "[BODY] == pat(*a*b*)",
    "[BODY] > 3",
    "[RESPONSE_TIME] < fast",
    "[RESPONSE_TIME] > 100",
    "[CERTIFICATE_EXPIRATION] > soon",
    "[CERTIFICATE_EXPIRATION] == 1d",
    "[CONNECTED] == false",
    "[IP] == 1.1.1.1",
  ]) {
    assert.ok(detail.includes(dropped), `${dropped} should be named`);
  }
  assert.equal(result.target?.["slowMs"], undefined);
  assert.ok(!result.notes.some((note) => note.code === "slow-is-degraded"));
});

test("response time bounds and certificate expiry are translated, with a one-day floor", () => {
  const result = one(withConditions("[RESPONSE_TIME] <= 800", "[CERTIFICATE_EXPIRATION] >= 1h"));
  assert.equal(result.target?.["slowMs"], 800);
  assert.equal(result.target?.["tlsWarnDays"], 1);
  assert.deepEqual(result.notes, [{ code: "slow-is-degraded" }]);
});

test("a body that must equal a literal is dropped for HTTP and becomes the expected value for DNS", () => {
  const http = one(withConditions("[BODY] == hello"));
  assert.deepEqual(http.notes, [{ code: "conditions-dropped", detail: "[BODY] == hello" }]);

  const dns = one(`endpoints:
  - name: r
    url: 1.1.1.1
    dns:
      query-name: example.com
    conditions:
      - "[BODY] == pat(*10.0.0.1*)"
`);
  assert.deepEqual(dns.target, { kind: "dns", host: "example.com", recordType: "A", resolver: "1.1.1.1", expectValue: "10.0.0.1" });
  assert.deepEqual(dns.notes, []);
  assert.equal(dns.type, "dns");
});

test("endpoints: methods, bodies, tcp ports, intervals and bare names", () => {
  const head = one("endpoints:\n  - name: h\n    url: https://e.com\n    method: head\n    body: '{}'\n");
  assert.equal(head.target?.["method"], "HEAD");
  assert.deepEqual(head.notes, [{ code: "credentials-dropped" }]);
  assert.equal(head.intervalSeconds, 60);
  assert.equal(head.enabled, true);

  const noPort = one("endpoints:\n  - name: t\n    url: tcp://db.internal\n");
  assert.equal(noPort.skip, "invalid");
  assert.equal(noPort.detail, "tcp url names no port");

  const noUrl = one("endpoints:\n  - name: n\n");
  assert.equal(noUrl.skip, "unsupported-type");
  assert.equal(noUrl.type, "http");
  assert.equal(noUrl.detail, "");
});

test("external endpoints without a usable interval are skipped; an empty file proposes nothing", () => {
  const result = parseGatus("external-endpoints:\n  - name: zero\n    heartbeat:\n      interval: 0s\n  - name: junk\n    heartbeat:\n      interval: soon\n");
  assert.deepEqual(result.map((candidate) => (candidate as { skip?: string }).skip), ["no-interval", "no-interval"]);
  assert.deepEqual(parseGatus(""), []);
});
