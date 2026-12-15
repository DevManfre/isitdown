import { test } from "node:test";
import assert from "node:assert/strict";
import { createMqttNotifier } from "../../src/notifiers/mqtt.notifier.ts";
import { ChannelError } from "../../src/notifiers/errors.ts";
import { ALL_KINDS, flood, opened, payloadFor, resolved } from "./contract/fixtures.ts";
import { broker } from "./mqttBroker.ts";

/** MQTT (roadmap 3.9), against the loopback broker in `mqttBroker.ts`. */

test("mqtt: a provider's state is published retained at QoS 1 under the prefix", async () => {
  const fake = await broker();
  try {
    await createMqttNotifier({ brokerUrl: fake.url }).send(opened);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fake.disconnects(), 1, "the connection is closed with a DISCONNECT");
    const [message] = fake.published;
    assert.equal(message?.topic, "isitdown/github");
    assert.equal(message?.qos, 1);
    assert.equal(message?.retain, true);
    assert.equal(message?.payload.status, "major_outage");
    assert.equal(message?.payload.kind, "incident_opened");
    assert.match(String(message?.payload.detail), /API requests failing/);
    assert.match(fake.connected[0]?.clientId ?? "", /^isitdown-[0-9a-f]{12}$/);
  } finally {
    fake.close();
  }
});

test("mqtt: an event that is not the provider's state is not retained, and a digest has its own topic", async () => {
  const fake = await broker();
  try {
    const notifier = createMqttNotifier({ brokerUrl: fake.url, topic: "home/status/" });
    await notifier.send(payloadFor("maintenance_upcoming"));
    await notifier.send(resolved);
    await notifier.send(flood);
    assert.deepEqual(
      fake.published.map(({ topic, retain }) => [topic, retain]),
      [
        ["home/status/github", false],
        ["home/status/github", true],
        ["home/status/digest", false],
      ],
    );
    assert.equal(fake.published[2]?.payload.kind, "digest");
  } finally {
    fake.close();
  }
});

test("mqtt: every kind of change is delivered, each on a connection of its own", async () => {
  const fake = await broker();
  try {
    const notifier = createMqttNotifier({ brokerUrl: fake.url });
    for (const kind of ALL_KINDS) await notifier.send(payloadFor(kind));
    assert.equal(fake.published.length, ALL_KINDS.length);
    assert.equal(fake.connected.length, ALL_KINDS.length);
  } finally {
    fake.close();
  }
});

test("mqtt: credentials go in the CONNECT packet when set", async () => {
  const fake = await broker();
  try {
    await createMqttNotifier({ brokerUrl: fake.url, username: "isitdown", password: "s3cret" }).send(opened);
    assert.equal(fake.connected[0]?.username, "isitdown");
    assert.equal(fake.connected[0]?.password, "s3cret");
  } finally {
    fake.close();
  }
});

test("mqtt: a refused connection is a ChannelError in the specification's words, without the password", async () => {
  const fake = await broker({ connack: 4 });
  try {
    await assert.rejects(
      createMqttNotifier({ brokerUrl: fake.url, username: "u", password: "s3cret" }).send(opened),
      (error: unknown) => {
        assert.ok(error instanceof ChannelError);
        assert.equal(error.channel, "mqtt");
        assert.equal(error.message, "mqtt notification failed: the broker refused the connection: bad user name or password");
        assert.ok(!error.message.includes("s3cret"));
        return true;
      },
    );
  } finally {
    fake.close();
  }
});

test("mqtt: a broker that closes before acknowledging is a failure, not a delivery", async () => {
  const fake = await broker({ puback: false });
  try {
    const sending = createMqttNotifier({ brokerUrl: fake.url }).send(opened);
    // Wait for the publish to arrive, then hang up without a PUBACK.
    while (fake.published.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    fake.hangUp();
    await assert.rejects(sending, /mqtt notification failed: the broker closed the connection/);
  } finally {
    fake.close();
  }
});

test("mqtt: a broker URL that is not mqtt or mqtts, or a wildcard in the topic, is refused", () => {
  assert.throws(() => createMqttNotifier({ brokerUrl: "http://broker" }), /brokerUrl must be mqtt:\/\/ or mqtts:\/\//);
  assert.throws(() => createMqttNotifier({ brokerUrl: "broker" }), /brokerUrl must be mqtt:\/\//);
  assert.throws(() => createMqttNotifier({ brokerUrl: "mqtt://b", topic: "a/#" }), /topic may not contain \+ or #/);
  assert.throws(() => createMqttNotifier({ brokerUrl: "" }), /brokerUrl is required for the mqtt channel/);
  assert.doesNotThrow(() => createMqttNotifier({ brokerUrl: "mqtts://[::1]" }));
});
