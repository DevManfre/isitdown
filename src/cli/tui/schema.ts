import { z } from "zod";
import { fleetStatusSchema } from "../mcp/schema.ts";
import { overallStatusSchema } from "../watch/schema.ts";

/**
 * The slice of `GET /status` the TUI reads (`src/ui/statusBody.ts`): the
 * MCP server's fleet shape plus the two fields only a screen shows — the
 * provider's components and whether it is muted. `.passthrough()` for the
 * same reason as everywhere else in the CLI.
 */
export const tuiStatusSchema = fleetStatusSchema.extend({
  providers: z.array(
    fleetStatusSchema.shape.providers.element.extend({
      mutedUntil: z.string().nullable().optional(),
      components: z
        .array(z.object({ id: z.string(), name: z.string(), status: overallStatusSchema }).passthrough())
        .optional(),
    }),
  ),
});

export type TuiStatus = z.infer<typeof tuiStatusSchema>;
export type TuiProvider = TuiStatus["providers"][number];
