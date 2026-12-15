import type { ChannelConfig, ServiceDefinition } from "../core/configSource.interface.ts";
import type { Logger } from "../core/logger.ts";
import type { StateStore } from "../core/stateStore.interface.ts";
import type { OverallStatus } from "../core/types.ts";
import { mqttPrefix, mqttSettingsSchema, publish, type MqttMessage } from "./mqtt.notifier.ts";

/**
 * Home Assistant over MQTT discovery — roadmap 7.6. With the mqtt channel's
 * `discovery` setting on, every enabled provider becomes a binary sensor in
 * Home Assistant with no YAML: `ON` while it has a problem, like the UI
 * edition's `/homeassistant` route, and gone again when the provider is.
 *
 * Not a notifier, and deliberately not fed by the diff engine. A notification
 * is news; this is a mirror of where every provider stands, so a provider that
 * has not changed since the container started is still an entity — which the
 * notifier, speaking only on a change, could never give. It sends no message
 * anyone reads, so the rule that alerts go through the diff engine is not in
 * play.
 *
 * Runs at the end of every cycle, and opens a connection only when something
 * changed since the last one it published: the first cycle publishes the whole
 * fleet, an ordinary one publishes nothing.
 */

/** Home Assistant's default discovery prefix. */
const DISCOVERY_PREFIX = "homeassistant";

/** A provider id as a Home Assistant object id: lowercase, digits, underscores. */
const slug = (providerId: string): string =>
  providerId.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

interface Entry {
  id: string;
  name: string;
  status: OverallStatus;
  incidents: number;
  statusUrl: string;
}

export interface MqttDiscovery {
  /**
   * Publishes what moved since the last call: a new or renamed provider's
   * config, a changed state, and an empty config for a provider no longer
   * enabled, which is how Home Assistant is told to remove the entity. Never
   * throws — a broker that is down is logged, and everything is retried on the
   * next cycle.
   */
  sync(channels: readonly ChannelConfig[], services: readonly ServiceDefinition[], store: StateStore): Promise<void>;
}

export function createMqttDiscovery(logger: Logger): MqttDiscovery {
  /** What was last published per provider, so an unchanged one costs nothing. */
  let published = new Map<string, { config: string; state: string }>();
  /** The prefix those went under, so a changed prefix starts over. */
  let publishedPrefix: string | undefined;

  return {
    async sync(channels, services, store) {
      const channel = channels.find((entry) => entry.id === "mqtt" && entry.enabled);
      if (channel === undefined) return;
      const parsed = mqttSettingsSchema.safeParse(channel.settings);
      // An invalid channel is already reported by the notifier that fails to
      // build from it; saying so again here would be the same error twice.
      if (!parsed.success || !parsed.data.discovery) return;
      const { brokerUrl, username, password } = parsed.data;
      const prefix = mqttPrefix(parsed.data.topic);
      if (prefix !== publishedPrefix) published = new Map();

      const entries: Entry[] = await Promise.all(
        services
          .filter((service) => service.enabled)
          .map(async (service) => {
            const last = (await store.getState(service.id)).last;
            return {
              id: service.id,
              name: service.name,
              status: last?.overallStatus ?? "unknown",
              incidents: last?.activeIncidents.length ?? 0,
              statusUrl: service.baseUrl,
            };
          }),
      );

      const next = new Map<string, { config: string; state: string }>();
      const messages: MqttMessage[] = [];
      for (const entry of entries) {
        const object = slug(entry.id);
        const stateTopic = `${prefix}/${entry.id}/state`;
        const config = JSON.stringify({
          name: entry.name,
          unique_id: `isitdown_${object}`,
          device_class: "problem",
          state_topic: stateTopic,
          value_template: "{{ value_json.state }}",
          json_attributes_topic: stateTopic,
          device: { identifiers: ["isitdown"], name: "IsItDown", manufacturer: "IsItDown" },
        });
        const state = JSON.stringify({
          // `problem` sensors read ON as "something is wrong", so an operational
          // provider is OFF and a dashboard of them is a row of calm tiles.
          state: entry.status === "operational" ? "OFF" : "ON",
          status: entry.status,
          incidents: entry.incidents,
          status_url: entry.statusUrl,
        });
        next.set(entry.id, { config, state });
        const before = published.get(entry.id);
        if (before?.config !== config) messages.push(retained(`${DISCOVERY_PREFIX}/binary_sensor/isitdown_${object}/config`, config));
        if (before?.state !== state) messages.push(retained(stateTopic, state));
      }
      for (const id of published.keys()) {
        if (next.has(id)) continue;
        // An empty retained config removes the entity; an empty retained
        // state clears what a later subscriber would otherwise still be told.
        messages.push(retained(`${DISCOVERY_PREFIX}/binary_sensor/isitdown_${slug(id)}/config`, ""));
        messages.push(retained(`${prefix}/${id}/state`, ""));
      }
      if (messages.length === 0) return;

      try {
        await publish(brokerUrl, { username, password }, messages);
        published = next;
        publishedPrefix = prefix;
      } catch (error) {
        logger.warn("mqtt discovery: could not publish to the broker; retrying next cycle", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
}

const retained = (topic: string, payload: string): MqttMessage => ({
  topic,
  payload: Buffer.from(payload, "utf8"),
  retain: true,
});
