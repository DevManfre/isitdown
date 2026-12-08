import { json, ref, ok } from "./shared.ts";
import type { Json } from "./shared.ts";

/** Health, readiness and the live status read. */
export const statusPaths: Json = {
  "/health": {
    get: {
      tags: ["Health"],
      summary: "Liveness, and only that: the process answers.",
      description: "Never fails because a provider is unreachable.",
      responses: { "200": ok(ref("Health")) },
    },
  },
  "/ready": {
    get: {
      tags: ["Health"],
      summary: "Readiness: whether polling is working.",
      description:
        "503 when the last cycle is more than three poll intervals old (or none has completed three intervals after start), or every provider failed in it. Before the first cycle a freshly started instance is ready, with lastCycleAt null. This is what the container healthcheck asks.",
      responses: {
        "200": ok(ref("Readiness")),
        "503": {
          description: "Polling is not working.",
          ...json(ref("Readiness")),
        },
      },
    },
  },
  "/status": {
    get: {
      tags: ["Status"],
      summary:
        "Current status of every provider, plus the poll clock and groups.",
      description:
        "A pure database read: safe to poll, never reaches upstream. The ETag covers everything but serverNow, so a repeat with If-None-Match inside one cycle answers 304; X-Server-Now carries the server's clock on both.",
      responses: {
        "200": {
          ...ok(ref("StatusPayload")),
          headers: { "X-Server-Now": { description: "The server's clock as it answered; equals serverNow.", schema: { type: "string" } } },
        },
        "304": {
          description: "Nothing but the clock changed since the ETag sent in If-None-Match.",
          headers: { "X-Server-Now": { description: "The server's clock as it answered.", schema: { type: "string" } } },
        },
      },
    },
  },
};

/** Shapes this module's operations answer with, referenced as `#/components/schemas/<name>`. */
export const statusSchemas: Json = {};
