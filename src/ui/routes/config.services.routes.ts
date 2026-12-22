import { z } from "zod";
import type { Router } from "express";
import { detectAdapter } from "../../adapters/detect.ts";
import { cadenceProblems, getAdapter, optionProblems } from "../../adapters/index.ts";
import { serviceDefinitionSchema } from "../../core/config.schema.ts";
import { readSettings } from "../dbSettings.ts";
import {
  describeServiceImpact,
  insertService,
  listServices,
  purgeService,
  restoreDeadline,
  restoreService,
  servicePatchSchema,
  softDeleteService,
  updateService,
} from "../dbServices.ts";
import type { UiRuntimeCore } from "../runtime.ts";
import { issues, refused } from "./config.shared.ts";
import { rollback } from "../db/open.ts";

const previewComponentsSchema = serviceDefinitionSchema.pick({
  adapter: true,
  baseUrl: true,
});

/**
 * The fields a read depends on (roadmap 5.10). `id` and `name` are not among
 * them: the form is still open, and a provider with no name yet can be read.
 */
const previewReadSchema = serviceDefinitionSchema.pick({
  adapter: true,
  baseUrl: true,
  options: true,
  components: true,
  scopeToComponents: true,
});

const tagList = serviceDefinitionSchema.shape.tags.unwrap();

/** A bulk edit (roadmap 5.5): which providers, and the fleet-wide fields to set on each. */
const bulkPatchSchema = z
  .object({
    ids: z
      .array(z.string().min(1))
      .min(1)
      .max(500)
      .refine((list) => new Set(list).size === list.length, { message: "ids must be unique" }),
    patch: servicePatchSchema
      .pick({ enabled: true, intervalMinutes: true, group: true, mutedUntil: true, tags: true })
      .strict()
      .prefault({}),
    /** Added to whatever each provider already carries, rather than replacing it. */
    addTags: tagList.default([]),
    removeTags: tagList.default([]),
  })
  .strict()
  .refine(
    (body) => Object.keys(body.patch).length > 0 || body.addTags.length > 0 || body.removeTags.length > 0,
    { message: "nothing to change" },
  );

/** Whatever the operator pasted into the base url field, before it is a service. */
const detectSchema = z.object({ url: z.string().min(1).max(2048) });

export function configServiceRoutes(runtime: UiRuntimeCore, router: Router): void {
  const db = runtime.db;

  /**
   * The bundled provider catalog (roadmap 5.11), with the ids already in use
   * marked rather than removed: a first run should read as a menu, and an
   * entry missing from that menu because it is already watched would look like
   * a catalog that forgot about it.
   *
   * No network on the request path: the list ships with the image, or — once
   * the operator opts into catalog updates (roadmap 2.2) — is the last signed
   * copy downloaded in the background. Detection stays the path for a page the
   * list does not have.
   */
  router.get("/config/catalog", (_req, res) => {
    const taken = new Set(listServices(db).map((service) => service.id));
    res.json({
      providers: runtime.catalogFeed.entries().map((entry) => ({
        ...entry,
        configured: taken.has(entry.id),
      })),
    });
  });

  /**
   * Configured providers whose catalog entry has moved since — roadmap 2.2.
   * Proposed, never applied: accepting one is an ordinary
   * `PATCH /config/services/:id` with the `to` it carries, so it goes through
   * every check an edit by hand does.
   */
  router.get("/config/catalog/proposals", (_req, res) => {
    res.json({ proposals: runtime.catalogFeed.proposals() });
  });

  /** Turns one proposal down, for this exact value: a later move asks again. */
  router.post("/config/catalog/proposals/:id/dismiss", (req, res) => {
    if (!runtime.catalogFeed.dismiss(req.params.id)) {
      res.status(404).json({ error: { message: `no catalog proposal for ${req.params.id}` } });
      return;
    }
    res.status(204).end();
  });

  router.post("/config/services", (req, res) => {
    const parsed = serviceDefinitionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    if (listServices(db).some((service) => service.id === parsed.data.id)) {
      res
        .status(409)
        .json({
          error: { message: `service ${parsed.data.id} already exists` },
        });
      return;
    }
    // Roadmap 11.1: an adapter whose options are a declared mapping checks them
    // here, while the operator is still looking at the form, rather than
    // letting a typo surface three minutes later as a failed poll.
    const problems = [
      ...optionProblems(parsed.data.adapter, parsed.data.options),
      ...cadenceProblems(parsed.data),
    ];
    if (problems.length > 0) {
      res.status(400).json({ error: { message: problems.join("; ") } });
      return;
    }
    insertService(db, parsed.data);
    res
      .status(201)
      .json(listServices(db).find((service) => service.id === parsed.data.id));
    // Fire-and-forget: the response must not wait on a provider's status page.
    // backfillOne never rejects; failures are logged inside the service.
    void runtime.backfill.backfillOne(parsed.data.id);
  });

  // Read-only reach upstream: it records nothing and notifies nothing, exactly
  // like the connection test — the picker just needs the list before a service
  // row exists.
  router.post("/config/services/preview-components", async (req, res) => {
    const parsed = previewComponentsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    let adapter;
    try {
      adapter = getAdapter(parsed.data.adapter);
    } catch {
      res
        .status(400)
        .json({
          error: { message: `unknown adapter: ${parsed.data.adapter}` },
        });
      return;
    }
    if (adapter.listComponents === undefined) {
      res.json({ supported: false, components: [] });
      return;
    }
    const { requestTimeoutSeconds } = readSettings(db, runtime.logger);
    try {
      const components = await adapter.listComponents(
        { id: "preview", name: "preview", baseUrl: parsed.data.baseUrl },
        { timeoutMs: requestTimeoutSeconds * 1000 },
      );
      res.json({ supported: true, components });
    } catch (error) {
      res
        .status(502)
        .json({
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
    }
  });

  /**
   * "Here is what I would read right now" for a provider that is not saved yet
   * (roadmap 5.10): the same single read as the adapter debug panel's probe,
   * run against the form's own values, so a wrong selector or base url shows
   * while the operator is still looking at it instead of at the first cycle.
   *
   * Read-only upstream like the preview above — it records nothing, notifies
   * nothing and touches no state. A provider that cannot be read is an answer
   * (`ok: false` and the adapter's own message), not a failure of the route.
   */
  router.post("/config/services/preview-read", async (req, res) => {
    const parsed = previewReadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    let adapter;
    try {
      adapter = getAdapter(parsed.data.adapter);
    } catch {
      res.status(400).json({ error: { message: `unknown adapter: ${parsed.data.adapter}` } });
      return;
    }
    const problems = optionProblems(parsed.data.adapter, parsed.data.options);
    if (problems.length > 0) {
      res.status(400).json({ error: { message: problems.join("; ") } });
      return;
    }
    const { requestTimeoutSeconds } = readSettings(db, runtime.logger);
    const startedAt = Date.now();
    try {
      const status = await adapter.fetchStatus(
        {
          id: "preview",
          name: "preview",
          baseUrl: parsed.data.baseUrl,
          options: parsed.data.options,
          components: parsed.data.components,
          scopeToComponents: parsed.data.scopeToComponents,
        },
        { timeoutMs: requestTimeoutSeconds * 1000 },
      );
      res.json({ ok: true, durationMs: Date.now() - startedAt, status });
    } catch (error) {
      res.json({
        ok: false,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  /**
   * Which adapter reads the page at a given url, and the base url it wants
   * (roadmap 1.14). Read-only upstream like the preview above: it records
   * nothing and notifies nothing, and no service row exists yet.
   *
   * A page nothing recognised answers 200 with `adapter: null` and the probes
   * it tried, the same way the connection test reports a provider that would
   * not answer: the dashboard asked a question and got an answer, and the
   * operator can still pick an adapter by hand.
   */
  router.post("/config/services/detect", async (req, res) => {
    const parsed = detectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    const { requestTimeoutSeconds } = readSettings(db, runtime.logger);
    try {
      res.json(
        await detectAdapter(parsed.data.url, {
          timeoutMs: requestTimeoutSeconds * 1000,
        }),
      );
    } catch (error) {
      // Only an unusable url reaches here — every probe failure is an outcome,
      // not an exception — so this is the request's own fault.
      res
        .status(400)
        .json({
          error: {
            message: error instanceof Error ? error.message : String(error),
          },
        });
    }
  });

  router.patch("/config/services/:id", (req, res) => {
    const parsed = servicePatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    if (refused(res, runtime.managed.refusesService(req.params.id, Object.keys(parsed.data)))) return;
    const existing = listServices(db).find(
      (service) => service.id === req.params.id,
    );
    if (existing !== undefined && parsed.data.options !== undefined) {
      // Against the adapter the row will have once the patch lands, which is
      // not always the one it has now.
      const problems = optionProblems(
        parsed.data.adapter ?? existing.adapter,
        parsed.data.options,
      );
      if (problems.length > 0) {
        res.status(400).json({ error: { message: problems.join("; ") } });
        return;
      }
    }
    if (existing !== undefined) {
      // The cadence the row will have once the patch lands: naming one of the
      // two intervals clears the other (see `updateService`), and an adapter
      // change can turn a probe's seconds into a status page's.
      const { intervalMinutes, intervalSeconds } = parsed.data;
      const problems = cadenceProblems({
        adapter: parsed.data.adapter ?? existing.adapter,
        intervalMinutes:
          intervalMinutes !== undefined
            ? intervalMinutes
            : typeof intervalSeconds === "number"
              ? null
              : existing.intervalMinutes,
        intervalSeconds:
          intervalSeconds !== undefined
            ? intervalSeconds
            : typeof intervalMinutes === "number"
              ? null
              : existing.intervalSeconds,
      });
      if (problems.length > 0) {
        res.status(400).json({ error: { message: problems.join("; ") } });
        return;
      }
    }
    if (!updateService(db, req.params.id, parsed.data)) {
      res
        .status(404)
        .json({ error: { message: `unknown service: ${req.params.id}` } });
      return;
    }
    res.json(listServices(db).find((service) => service.id === req.params.id));
  });

  /**
   * Several providers changed together — roadmap 5.5. Only the fields that make
   * sense across a fleet (cadence, group, tags, mute, on/off): a name or a base
   * url shared by ten providers is a mistake, not an edit.
   *
   * All or nothing: every id is checked to exist and every cadence checked
   * against its own adapter before anything is written, then the writes happen
   * in one transaction, so a bulk edit never leaves half the selection changed.
   */
  router.patch("/config/services", (req, res) => {
    const parsed = bulkPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: { message: issues(parsed.error) } });
      return;
    }
    const { ids, patch, addTags, removeTags } = parsed.data;
    const byId = new Map(listServices(db).map((service) => [service.id, service]));
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      res.status(404).json({ error: { message: `unknown service: ${unknown.join(", ")}` } });
      return;
    }
    const fields = [...Object.keys(patch), ...(addTags.length + removeTags.length > 0 ? ["tags"] : [])];
    const managed = ids.map((id) => runtime.managed.refusesService(id, fields)).filter((reason) => reason !== null);
    if (refused(res, managed.length === 0 ? null : managed.join("; "))) return;
    const problems: string[] = [];
    const writes = ids.map((id) => {
      const existing = byId.get(id)!;
      let tags = patch.tags === undefined ? existing.tags ?? [] : patch.tags ?? [];
      tags = [...new Set([...tags.filter((tag) => !removeTags.includes(tag)), ...addTags])];
      const tagsChanged = patch.tags !== undefined || addTags.length > 0 || removeTags.length > 0;
      if (patch.intervalMinutes !== undefined) {
        // A minute cadence clears a seconds one (see `updateService`), so the
        // row is judged as it will be once the write lands.
        for (const problem of cadenceProblems({
          adapter: existing.adapter,
          intervalMinutes: patch.intervalMinutes,
          intervalSeconds: typeof patch.intervalMinutes === "number" ? null : existing.intervalSeconds,
        })) {
          problems.push(`${id}: ${problem}`);
        }
      }
      if (tags.length > 20) problems.push(`${id}: a provider carries at most 20 tags`);
      return { id, patch: { ...patch, ...(tagsChanged ? { tags: tags.length === 0 ? null : tags } : {}) } };
    });
    if (problems.length > 0) {
      res.status(400).json({ error: { message: problems.join("; ") } });
      return;
    }
    db.exec("BEGIN");
    try {
      for (const write of writes) updateService(db, write.id, write.patch);
      db.exec("COMMIT");
    } catch (error) {
      rollback(db);
      throw error;
    }
    const wanted = new Set(ids);
    res.json({ services: listServices(db).filter((service) => wanted.has(service.id)) });
  });

  // Read before the destructive write it precedes: the confirmation names what
  // the cascade will take, so "remove" stops being a leap in the dark.
  router.get("/config/services/:id/impact", (req, res) => {
    const impact = describeServiceImpact(db, req.params.id);
    if (impact === null) {
      res
        .status(404)
        .json({ error: { message: `unknown service: ${req.params.id}` } });
      return;
    }
    res.json(impact);
  });

  /**
   * A removal is a soft delete: the provider leaves the dashboard and the poll
   * cycle at once, and its history waits out a grace period in which the whole
   * thing can be undone. The response says when that runs out, because the
   * dashboard's undo affordance is only honest if it knows.
   */
  router.delete("/config/services/:id", (req, res) => {
    if (refused(res, runtime.managed.refusesService(req.params.id))) return;
    const removedAt = new Date().toISOString();
    if (!softDeleteService(db, req.params.id, new Date(removedAt))) {
      res
        .status(404)
        .json({ error: { message: `unknown service: ${req.params.id}` } });
      return;
    }
    res.json({
      removed: req.params.id,
      removedAt,
      restoreUntil: restoreDeadline(removedAt),
    });
  });

  /** Undo, for as long as the grace period lasts: nothing was taken, so nothing is rebuilt. */
  router.post("/config/services/:id/restore", (req, res) => {
    if (!restoreService(db, req.params.id)) {
      res
        .status(404)
        .json({ error: { message: `no removed service: ${req.params.id}` } });
      return;
    }
    res.json(listServices(db).find((service) => service.id === req.params.id));
    // The provider was invisible while removed, so its history has a hole where
    // the grace period was. Same fire-and-forget backfill an add gets.
    void runtime.backfill.backfillOne(req.params.id);
  });

  /**
   * "Remove it now" — the destructive half, kept behind its own path rather
   * than a flag on the delete above, so nothing can reach it by accident. This
   * is the call that takes the samples, incidents, maintenances and rules
   * `GET /config/services/:id/impact` named.
   */
  router.delete("/config/services/:id/permanently", (req, res) => {
    if (refused(res, runtime.managed.refusesService(req.params.id))) return;
    if (!purgeService(db, req.params.id)) {
      res
        .status(404)
        .json({ error: { message: `unknown service: ${req.params.id}` } });
      return;
    }
    // The provider is gone, so are its diagnostics: probes for an id nothing
    // polls any more would sit in memory until the process ends.
    runtime.adapterDebug.forget(req.params.id);
    res.json({ purged: req.params.id });
  });

  // The only route that reaches a provider on demand. It records nothing: a
  // connection test is diagnostics, not history and not an alert.
  router.post("/config/services/:id/test", async (req, res) => {
    const service = listServices(db).find(
      (entry) => entry.id === req.params.id,
    );
    if (service === undefined) {
      res
        .status(404)
        .json({ error: { message: `unknown service: ${req.params.id}` } });
      return;
    }
    const { requestTimeoutSeconds } = readSettings(db, runtime.logger);
    try {
      const status = await getAdapter(service.adapter).fetchStatus(
        {
          id: service.id,
          name: service.name,
          baseUrl: service.baseUrl,
          options: service.options,
          components: service.components,
          scopeToComponents: service.scopeToComponents,
        },
        { timeoutMs: requestTimeoutSeconds * 1000 },
      );
      res.json({ ok: true, overallStatus: status.overallStatus });
    } catch (error) {
      res.json({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
