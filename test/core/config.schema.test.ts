import { test } from "node:test";
import assert from "node:assert/strict";
import { serviceDefinitionSchema, pollingSchema, localeSchema } from "../../src/core/config.schema.ts";
import { routingRuleSchema, routingRulesSchema } from "../../src/core/config.schema.ts";

test("service definition accepts a minimal valid entry and defaults enabled to true", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
  });
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.baseUrl, "https://www.githubstatus.com");
});

test("service definition strips a trailing slash from baseUrl", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com/",
  });
  assert.equal(parsed.baseUrl, "https://www.githubstatus.com");
});

test("service definition rejects an id that is not a lowercase slug", () => {
  for (const id of ["GitHub", "git hub", "", "-github", "git_hub"]) {
    assert.throws(
      () =>
        serviceDefinitionSchema.parse({
          id,
          name: "GitHub",
          adapter: "statuspage",
          baseUrl: "https://x.example",
        }),
      `expected id ${JSON.stringify(id)} to be rejected`,
    );
  }
});

test("service definition rejects a baseUrl that is not http or https", () => {
  for (const baseUrl of ["ftp://x.example", "not a url", "", "//x.example"]) {
    assert.throws(
      () =>
        serviceDefinitionSchema.parse({
          id: "github",
          name: "GitHub",
          adapter: "statuspage",
          baseUrl,
        }),
      `expected baseUrl ${JSON.stringify(baseUrl)} to be rejected`,
    );
  }
});

test("service definition rejects an empty name", () => {
  assert.throws(() =>
    serviceDefinitionSchema.parse({
      id: "github",
      name: "",
      adapter: "statuspage",
      baseUrl: "https://x.example",
    }),
  );
});

test("service definition keeps adapter options when given", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "acme",
    name: "Acme",
    adapter: "custom",
    baseUrl: "https://acme.example",
    options: { selector: "#status" },
  });
  assert.deepEqual(parsed.options, { selector: "#status" });
});

test("a service definition without components defaults to an empty selection", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
  });
  assert.deepEqual(parsed.components, []);
});

test("a service definition reports the whole page unless it is scoped", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "cloudflare",
    name: "Cloudflare",
    adapter: "statuspage",
    baseUrl: "https://www.cloudflarestatus.com",
  });
  assert.equal(parsed.scopeToComponents, false);
});

test("a service definition can be scoped to its selection", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "cloudflare",
    name: "Cloudflare",
    adapter: "statuspage",
    baseUrl: "https://www.cloudflarestatus.com",
    components: [{ id: "57ctn3f2qsyj", name: "Amsterdam, Netherlands - (AMS)" }],
    scopeToComponents: true,
  });
  assert.equal(parsed.scopeToComponents, true);
});

test("a component selection carries id and name", () => {
  const parsed = serviceDefinitionSchema.parse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
    components: [{ id: "8l4ygp009s5s", name: "Git Operations" }],
  });
  assert.deepEqual(parsed.components, [{ id: "8l4ygp009s5s", name: "Git Operations" }]);
});

test("a component entry with an empty id is rejected", () => {
  const result = serviceDefinitionSchema.safeParse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
    components: [{ id: "", name: "Git Operations" }],
  });
  assert.equal(result.success, false);
});

test("a component selection with a duplicated id is rejected", () => {
  const result = serviceDefinitionSchema.safeParse({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com",
    components: [
      { id: "c1", name: "A" },
      { id: "c1", name: "A" },
    ],
  });
  assert.equal(result.success, false);
});

test("polling schema fills every default", () => {
  assert.deepEqual(pollingSchema.parse({}), {
    intervalMinutes: 3,
    requestTimeoutSeconds: 8,
    maxRetries: 3,
    failureThreshold: 5,
    adaptivePolling: true,
    confirmSamples: 1,
    adaptiveIntervalMinutes: 1,
    // Stable providers keep their own cadence until asked (roadmap 8.5).
    calmCeilingMinutes: 0,
    // Correlated-outage detection is off until asked for (roadmap 2.7): it is
    // the one polling setting that replaces alerts rather than adding them.
    correlationThreshold: 0,
    correlationWindowMinutes: 10,
  });
});

test("polling schema rejects a zero, negative or fractional interval", () => {
  for (const intervalMinutes of [0, -1, 1.5]) {
    assert.throws(() => pollingSchema.parse({ intervalMinutes }), `interval ${intervalMinutes}`);
  }
});

test("polling schema rejects an interval beyond a day", () => {
  assert.throws(() => pollingSchema.parse({ intervalMinutes: 1441 }));
  assert.equal(pollingSchema.parse({ intervalMinutes: 1440 }).intervalMinutes, 1440);
});

test("locale schema defaults to en and rejects a non-tag", () => {
  assert.equal(localeSchema.parse(undefined), "en");
  assert.equal(localeSchema.parse("it"), "it");
  assert.throws(() => localeSchema.parse("EN"));
  assert.throws(() => localeSchema.parse(""));
});

test("a routing rule defaults to every class, every severity and every channel", () => {
  const parsed = routingRuleSchema.parse({ provider: "*" });
  assert.deepEqual(parsed, {
    provider: "*",
    classes: ["status", "incident", "maintenance", "monitoring"],
    minSeverity: "any",
    channels: ["*"],
  });
});

test("a routing rule accepts a provider slug, an empty channel list and a wildcard", () => {
  assert.equal(routingRuleSchema.parse({ provider: "github" }).provider, "github");
  assert.deepEqual(routingRuleSchema.parse({ provider: "github", channels: [] }).channels, []);
  assert.deepEqual(
    routingRuleSchema.parse({ provider: "*", channels: ["telegram", "webpush"] }).channels,
    ["telegram", "webpush"],
  );
});

test("a routing rule accepts the two targets that are not plain provider ids", () => {
  // Both were evaluated by core before this schema knew about them, which meant
  // a `group:` rule in a Light config.yml was rejected at load (roadmap 2.6/2.9).
  assert.equal(routingRuleSchema.parse({ provider: "group:deploy-path" }).provider, "group:deploy-path");
  assert.equal(routingRuleSchema.parse({ provider: "github#8l4ygp009s5s" }).provider, "github#8l4ygp009s5s");
  // A component id is the provider's own: Better Stack and Uptime Kuma write
  // numbers, Statuspage writes hex, a scraper writes whatever the page called it.
  assert.equal(routingRuleSchema.safeParse({ provider: "homelab#42" }).success, true);
  assert.equal(routingRuleSchema.safeParse({ provider: "betterstack#Uptime.API" }).success, true);
});

test("a routing rule refuses a half-written group or component target", () => {
  assert.equal(routingRuleSchema.safeParse({ provider: "group:" }).success, false);
  // Roadmap 5.4: a tag target is spelled like a group one.
  assert.equal(routingRuleSchema.safeParse({ provider: "tag:critical" }).success, true);
  assert.equal(routingRuleSchema.safeParse({ provider: "tag:" }).success, false);
  assert.equal(routingRuleSchema.safeParse({ provider: "github#" }).success, false);
  assert.equal(routingRuleSchema.safeParse({ provider: "#api" }).success, false);
  assert.equal(routingRuleSchema.safeParse({ provider: "GitHub#api" }).success, false);
});

test("a routing rule refuses an unknown class, an unknown floor and a bad provider", () => {
  assert.equal(routingRuleSchema.safeParse({ provider: "*", classes: ["outage"] }).success, false);
  assert.equal(routingRuleSchema.safeParse({ provider: "*", minSeverity: "critical" }).success, false);
  assert.equal(routingRuleSchema.safeParse({ provider: "GitHub" }).success, false);
});

test("the rule list accepts an empty array and rejects a non-array", () => {
  assert.deepEqual(routingRulesSchema.parse([]), []);
  assert.equal(routingRulesSchema.safeParse({}).success, false);
});
