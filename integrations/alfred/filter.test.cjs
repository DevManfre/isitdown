// Runs under Node: `node --test integrations/alfred/filter.test.cjs`.
const test = require("node:test");
const assert = require("node:assert");
// The repo's package.json is "type": "module", which would make filter.js ESM;
// Alfred runs it as a plain script, so load it as one.
const vm = require("node:vm");
const fs = require("node:fs");
const sandbox = { module: { exports: {} }, JSON, Date, Math, Number, String, Array, isNaN, encodeURIComponent };
vm.runInNewContext(fs.readFileSync(__dirname + "/workflow/filter.js", "utf8"), sandbox);
const { buildResponse } = sandbox.module.exports;

const NOW = Date.parse("2026-01-01T12:00:00Z");
const p = (id, name, overallStatus, extra) =>
  Object.assign({ id, name, enabled: true, overallStatus, fetchedAt: "2026-01-01T11:57:00Z", extra: { x: 1 } }, extra);
const body = JSON.stringify({
  serverNow: "x",
  providers: [
    p("github", "GitHub", "operational"),
    p("anthropic", "Anthropic", "major_outage"),
    p("cloudflare", "Cloudflare", "degraded"),
    p("off", "Muted", "major_outage", { enabled: false }),
    p("new", "Fresh", "unknown", { fetchedAt: null }),
  ],
});
// round-trip through JSON: the sandbox's arrays belong to another realm
const run = (code, http, text, q) => JSON.parse(JSON.stringify(buildResponse(code, http, text, "http://h:3000/", q || "", NOW)));

test("worst first, disabled hidden, deep link is the hash route", () => {
  const r = run(0, 200, body);
  assert.deepStrictEqual(r.items.map((i) => i.title), ["Anthropic", "Cloudflare", "Fresh", "GitHub"]);
  assert.strictEqual(r.items[0].arg, "http://h:3000/#/providers/anthropic");
  assert.strictEqual(r.items[0].subtitle, "Major outage · checked 3 min ago");
  assert.strictEqual(r.items[0].icon.path, "icons/major_outage.png");
  assert.strictEqual(r.items[2].subtitle, "No data yet · never checked");
});

test("filters by name, id and status words", () => {
  assert.deepStrictEqual(run(0, 200, body, "git").items.map((i) => i.title), ["GitHub"]);
  assert.deepStrictEqual(run(0, 200, body, "degraded").items.map((i) => i.title), ["Cloudflare"]);
  const none = run(0, 200, body, "zzz");
  assert.strictEqual(none.items[0].valid, false);
});

test("unreachable, auth, http, non-JSON and wrong shape are one explanatory item each", () => {
  const titles = [
    run(7, 0, ""),
    run(0, 401, ""),
    run(0, 500, ""),
    run(0, 200, "<html>"),
    run(0, 200, "{}"),
    run(0, 200, JSON.stringify({ providers: [{ id: "a" }] })),
    run(0, 200, JSON.stringify({ providers: [p("a", "A", "bogus")] })),
  ].map((r) => {
    assert.strictEqual(r.items.length, 1);
    assert.strictEqual(r.items[0].valid, false);
    return r.items[0].title;
  });
  assert.match(titles[0], /unreachable/);
  assert.match(titles[1], /token/);
  assert.match(titles[5], /shape/);
});
