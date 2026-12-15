import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChannelConfig, ServiceDefinition } from "../../src/core/configSource.interface.ts";
import type { Logger } from "../../src/core/logger.ts";
import type { StateStore } from "../../src/core/stateStore.interface.ts";
import type { NormalizedStatus, OverallStatus } from "../../src/core/types.ts";
import { createMqttDiscovery } from "../../src/notifiers/mqtt.discovery.ts";
import { broker } from "./mqttBroker.ts";

/**
 * Home Assistant over MQTT discovery (roadmap 7.6), against the loopback
 * broker: what Home Assistant is told when a provider appears, changes and
 * goes, and that a cycle where nothing moved says nothing.
 */

const service = (id: string, name: string): ServiceDefinition => ({
  id,
  name,
  adapter: "statuspage",
  baseUrl: `https://status.${id}.example`,
  enabled: true,
});

/** Only what the mirror reads: the last reading of each provider. */
function storeOf(statuses: Record<string, OverallStatus>): StateStore {
  return {
    async getState(id: string) {
      const status = statuses[id];
      const last =
        status === undefined
          ? null
          : ({ providerId: id, overallStatus: status, components: [], activeIncidents: [] } as unknown as NormalizedStatus);
      return { last };
    },
  } as unknown as StateStore;
}

const mqtt = (url: string, settings: Record<string, string> = {}): ChannelConfig[] => [
  { id: "mqtt", enabled: true, settings: { brokerUrl: url, discovery: "true", ...settings } } as ChannelConfig,
];

function quietLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { debug() {}, info() {}, error() {}, warn: (message) => void warnings.push(message), warnings };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("mqtt discovery: every enabled provider becomes a retained problem sensor with its state", async () => {
  const fake = await broker();
  try {
    const mirror = createMqttDiscovery(quietLogger());
    await mirror.sync(
      mqtt(fake.url),
      [service("github", "GitHub"), { ...service("off", "Off"), enabled: false }, service("new", "New")],
      storeOf({ github: "major_outage" }),
    );
    await settle();

    const topics = fake.published.map((message) => message.topic);
    assert.deepEqual(topics, [
      "homeassistant/binary_sensor/isitdown_github/config",
      "isitdown/github/state",
      "homeassistant/binary_sensor/isitdown_new/config",
      "isitdown/new/state",
    ]);
    assert.ok(fake.published.every((message) => message.retain && message.qos === 1));
    assert.equal(fake.connected.length, 1, "the whole fleet goes over one connection");

    const [config, state, , unpolled] = fake.published;
    assert.equal(config?.payload.unique_id, "isitdown_github");
    assert.equal(config?.payload.name, "GitHub");
    assert.equal(config?.payload.device_class, "problem");
    assert.equal(config?.payload.state_topic, "isitdown/github/state");
    assert.equal(state?.payload.state, "ON");
    assert.equal(state?.payload.status, "major_outage");
    // Never polled yet is not "all good": a problem sensor reads that as ON.
    assert.equal(unpolled?.payload.state, "ON");
    assert.equal(unpolled?.payload.status, "unknown");
  } finally {
    fake.close();
  }
});

test("mqtt discovery: a cycle where nothing moved publishes nothing, and a change publishes only the state", async () => {
  const fake = await broker();
  try {
    const mirror = createMqttDiscovery(quietLogger());
    const services = [service("github", "GitHub"), service("cloudflare", "Cloudflare")];
    await mirror.sync(mqtt(fake.url), services, storeOf({ github: "operational", cloudflare: "operational" }));
    await mirror.sync(mqtt(fake.url), services, storeOf({ github: "operational", cloudflare: "operational" }));
    await settle();
    assert.equal(fake.connected.length, 1, "the unchanged cycle did not even connect");

    await mirror.sync(mqtt(fake.url), services, storeOf({ github: "degraded", cloudflare: "operational" }));
    await settle();
    const last = fake.published.slice(4);
    assert.deepEqual(
      last.map((message) => [message.topic, message.payload.state]),
      [["isitdown/github/state", "ON"]],
    );
  } finally {
    fake.close();
  }
});

test("mqtt discovery: a provider that is gone is removed from Home Assistant with empty retained messages", async () => {
  const fake = await broker();
  try {
    const mirror = createMqttDiscovery(quietLogger());
    const statuses = storeOf({ github: "operational", cloudflare: "operational" });
    await mirror.sync(mqtt(fake.url), [service("github", "GitHub"), service("cloudflare", "Cloudflare")], statuses);
    await mirror.sync(mqtt(fake.url), [service("github", "GitHub")], statuses);
    await settle();

    const removal = fake.published.slice(4);
    assert.deepEqual(
      removal.map((message) => [message.topic, message.raw, message.retain]),
      [
        ["homeassistant/binary_sensor/isitdown_cloudflare/config", "", true],
        ["isitdown/cloudflare/state", "", true],
      ],
    );
  } finally {
    fake.close();
  }
});

test("mqtt discovery: the channel's prefix and credentials are the ones used", async () => {
  const fake = await broker();
  try {
    await createMqttDiscovery(quietLogger()).sync(
      mqtt(fake.url, { topic: "home/status/", username: "isitdown", password: "s3cret" }),
      [service("GitHub.com", "GitHub")],
      storeOf({ "GitHub.com": "operational" }),
    );
    await settle();
    assert.deepEqual(
      fake.published.map((message) => message.topic),
      ["homeassistant/binary_sensor/isitdown_github_com/config", "home/status/GitHub.com/state"],
    );
    assert.equal(fake.published[1]?.payload.state, "OFF");
    assert.equal(fake.connected[0]?.username, "isitdown");
    assert.equal(fake.connected[0]?.password, "s3cret");
  } finally {
    fake.close();
  }
});

test("mqtt discovery: off unless the enabled mqtt channel asks for it", async () => {
  const fake = await broker();
  try {
    const mirror = createMqttDiscovery(quietLogger());
    const services = [service("github", "GitHub")];
    const statuses = storeOf({ github: "operational" });
    await mirror.sync([], services, statuses);
    await mirror.sync(mqtt(fake.url, { discovery: "" }), services, statuses);
    await mirror.sync([{ ...(mqtt(fake.url)[0] as ChannelConfig), enabled: false }], services, statuses);
    await mirror.sync(mqtt("http://not-a-broker"), services, statuses);
    await settle();
    assert.equal(fake.connected.length, 0);
  } finally {
    fake.close();
  }
});

test("mqtt discovery: a broker that is down is logged, never thrown, and everything is retried next cycle", async () => {
  const fake = await broker({ puback: false });
  const logger = quietLogger();
  const mirror = createMqttDiscovery(logger);
  const services = [service("github", "GitHub")];
  const statuses = storeOf({ github: "operational" });
  try {
    const pending = mirror.sync(mqtt(fake.url), services, statuses);
    await settle();
    fake.hangUp();
    await pending;
    assert.match(logger.warnings[0] ?? "", /retrying next cycle/);
  } finally {
    fake.close();
  }

  const healthy = await broker();
  try {
    await mirror.sync(mqtt(healthy.url), services, statuses);
    await settle();
    assert.equal(healthy.published.length, 2, "the failed cycle's messages were sent again");
  } finally {
    healthy.close();
  }
});
