import { stringify } from "yaml";
import type { CatalogEntry } from "../../adapters/catalog.ts";
import type { InitChannel } from "./channels.ts";

/** The JSON Schema `config.example.yml` points at (roadmap 11.5), so an editor checks the file as it is typed. */
export const SCHEMA_LINE =
  "# yaml-language-server: $schema=https://raw.githubusercontent.com/DevManfre/isitdown/main/schema/config.schema.json";

/** One provider as `config.yml` writes it: the catalog's four fields, nothing else. */
export type InitService = Pick<CatalogEntry, "id" | "name" | "adapter" | "baseUrl">;

/**
 * The base path and nothing more (roadmap 16.2): the providers, one channel
 * with its credentials as `${VAR}` references. Every default left implicit,
 * so the file reads the same as `config.example.yml`'s first screen.
 */
export function renderConfig(services: readonly InitService[], channel: InitChannel): string {
  const document = {
    services: services.map(({ id, name, adapter, baseUrl }) => ({ id, name, adapter, baseUrl })),
    notifications: {
      [channel.id]: {
        enabled: true,
        ...Object.fromEntries(channel.fields.map((field) => [field.key, `\${${field.env}}`])),
      },
    },
  };
  return `${SCHEMA_LINE}\n# Written by 'isitdown init'. Secrets live in .env, never here.\n\n${stringify(document)}`;
}

/**
 * `KEY=value` lines. A value with a space, `#`, `$` or a quote is single-quoted,
 * which Docker Compose reads literally — no interpolation, no escapes. The one
 * thing single quotes cannot hold is a single quote; such a value is
 * double-quoted with `\\` and `"` escaped instead.
 */
export function renderEnv(values: ReadonlyMap<string, string>): string {
  const quote = (value: string): string => {
    if (/^[\w@%+=:,./-]*$/.test(value)) return value;
    if (!value.includes("'")) return `'${value}'`;
    return `"${value.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
  };
  return [...values].map(([key, value]) => `${key}=${quote(value)}\n`).join("");
}

/** A provider id from a status page's host: `status.example.com` → `example`. */
export function idFromHost(hostname: string, taken: ReadonlySet<string>): string {
  const labels = hostname.toLowerCase().split(".").filter((label) => !["www", "status", "statuspage"].includes(label));
  const base = (labels.length > 1 ? labels.slice(0, -1) : labels).join("-").replace(/[^a-z0-9-]/g, "-").replace(/^-+/, "") || "provider";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}
