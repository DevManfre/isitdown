import { z } from "zod";

/**
 * The two reads `isitdown doctor` makes, validated like any other external
 * input. `.passthrough()` for the same reason as `watch/schema.ts`: a field the
 * server adds later must not break a client that does not read it.
 */
const nullableDate = z.string().nullable();

export const doctorResponseSchema = z
  .object({
    version: z.string(),
    update: z.object({ status: z.enum(["unknown", "current", "available", "failed"]), latestVersion: z.string().nullable() }).passthrough(),
    lastCycleAt: nullableDate,
    intervalMinutes: z.number().positive(),
    channels: z.array(z.object({ id: z.string(), lastOkAt: nullableDate }).passthrough()),
    deadLetters: z.number().int().nonnegative(),
    storage: z
      .object({ dbBytes: z.number().nonnegative(), freeBytes: z.number().nonnegative().nullable(), quickCheck: z.string() })
      .passthrough(),
    heartbeat: z.boolean(),
    backup: z.object({ lastOkAt: nullableDate, lastError: z.string().nullable() }).passthrough(),
  })
  .passthrough();

export type DoctorResponse = z.infer<typeof doctorResponseSchema>;

export const installHealthSchema = z
  .object({
    abandoned: z.array(z.object({ id: z.string(), name: z.string() }).passthrough()),
    checks: z.array(z.object({ id: z.string(), state: z.enum(["ok", "warn", "unknown"]) }).passthrough()),
  })
  .passthrough();

export type InstallHealth = z.infer<typeof installHealthSchema>;
