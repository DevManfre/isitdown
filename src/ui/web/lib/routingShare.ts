import { EVENT_CLASSES, GROUP_PREFIX, SEVERITY_FLOORS, TAG_PREFIX, componentTargetOf } from "../../../core/routing.ts";
import type { DescribedChannel, RoutingRule, ServiceDefinition } from "@/lib/types.ts";

/** The file `examples/routing/*.json` is written in — roadmap 14.11. */
const FORMAT = "isitdown.routing";

export interface SharedRules {
  name: string;
  rules: RoutingRule[];
}

export const rulesToJson = (name: string, rules: RoutingRule[]): string =>
  JSON.stringify({ format: FORMAT, version: 1, name, rules }, null, 2);

type ReadRules =
  | { ok: true; value: SharedRules }
  | { ok: false; reason: "unreadable" | "not-rules" }
  | { ok: false; reason: "rule"; position: number };

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** Checked enough to preview; the server checks the rest, unknown channels included. */
export function readRules(text: string): ReadRules {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const file = parsed as { format?: unknown; name?: unknown; rules?: unknown } | null;
  if (file === null || typeof file !== "object" || file.format !== FORMAT || !Array.isArray(file.rules)) {
    return { ok: false, reason: "not-rules" };
  }
  const bad = file.rules.findIndex((rule: Partial<Record<keyof RoutingRule, unknown>> | null) => {
    if (rule === null || typeof rule !== "object" || typeof rule.provider !== "string") return true;
    if (!strings(rule.classes) || !strings(rule.channels)) return true;
    return (
      !rule.classes.every((name) => (EVENT_CLASSES as readonly string[]).includes(name)) ||
      !(SEVERITY_FLOORS as readonly unknown[]).includes(rule.minSeverity)
    );
  });
  if (bad !== -1) return { ok: false, reason: "rule", position: bad + 1 };
  return { ok: true, value: { name: typeof file.name === "string" ? file.name : "", rules: file.rules as RoutingRule[] } };
}

type Fleet = Pick<ServiceDefinition, "id"> & { group?: string | null; tags?: string[] | null | undefined };

/** What the rules name that will not do anything here: channels that are off, targets nobody matches. */
export function idleParts(rules: RoutingRule[], channels: Pick<DescribedChannel, "id" | "enabled">[], services: Fleet[]) {
  const off = new Set(channels.filter((channel) => !channel.enabled).map((channel) => channel.id));
  const matches = (target: string): boolean => {
    if (target === "*") return true;
    if (target.startsWith(GROUP_PREFIX)) return services.some((s) => s.group === target.slice(GROUP_PREFIX.length));
    if (target.startsWith(TAG_PREFIX)) return services.some((s) => (s.tags ?? []).includes(target.slice(TAG_PREFIX.length)));
    const id = componentTargetOf(target)?.providerId ?? target;
    return services.some((s) => s.id === id);
  };
  const once = (list: string[]): string[] => [...new Set(list)];
  return {
    channelsOff: once(rules.flatMap((rule) => rule.channels).filter((id) => off.has(id))),
    unmatched: once(rules.map((rule) => rule.provider).filter((target) => !matches(target))),
  };
}
