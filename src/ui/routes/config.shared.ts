import type { Response } from "express";
import type { z } from "zod";

/** A zod failure as the one-line message every config route answers a 400 with. */
export const issues = (error: z.ZodError): string =>
  error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("; ");

/** Answers 409 when the configuration file owns what a write would change (roadmap 7.14). */
export function refused(res: Response, reason: string | null): boolean {
  if (reason === null) return false;
  res.status(409).json({ error: { message: reason } });
  return true;
}
