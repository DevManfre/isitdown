import { Router } from "express";
import { z } from "zod";
import { DRILL_DEFAULT_MINUTES, DRILL_MAX_MINUTES } from "../fireDrill.ts";
import type { UiRuntimeCore } from "../runtime.ts";

const startBody = z
  .object({
    providerId: z.string().min(1),
    minutes: z.number().int().min(1).max(DRILL_MAX_MINUTES).optional(),
  })
  .strict();

const idParam = z.coerce.number().int().positive();

/**
 * Fire drills — roadmap 15.10. Starting one sends real messages to real people,
 * so the dashboard asks before it calls this; the route itself is the
 * operator's (`admin`) and nobody else's.
 */
export function drillsRoutes(runtime: UiRuntimeCore): Router {
  const router = Router();

  router.get("/drills/current", (_req, res) => {
    res.json(runtime.drills.current() ?? { drill: null, reached: [] });
  });

  router.post("/drills", async (req, res) => {
    const parsed = startBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: { message: parsed.error.issues.map((issue) => issue.message).join("; ") } });
      return;
    }
    const { providerId, minutes } = parsed.data;
    if (!runtime.listAllServices().some((service) => service.id === providerId)) {
      res.status(404).json({ error: { message: `no provider called ${providerId}` } });
      return;
    }
    const result = await runtime.drills.start(providerId, minutes ?? DRILL_DEFAULT_MINUTES);
    if (result.kind === "busy") {
      res.status(409).json({ error: { message: "a fire drill is already running" }, drill: result.drill });
      return;
    }
    res.status(201).json({ drill: result.drill });
  });

  router.post("/drills/:id/end", async (req, res) => {
    const id = idParam.safeParse(req.params["id"]);
    if (!id.success) {
      res.status(400).json({ error: { message: "not a drill id" } });
      return;
    }
    const drill = await runtime.drills.end(id.data);
    if (drill === null) {
      res.status(404).json({ error: { message: `no running drill ${id.data}` } });
      return;
    }
    res.json({ drill });
  });

  return router;
}
