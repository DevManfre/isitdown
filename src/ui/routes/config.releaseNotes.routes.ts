import type { Router } from "express";
import { readSettings } from "../dbSettings.ts";
import {
  fetchReleaseNotes,
  readBundledReleaseNotes,
  releasePageUrl,
  type ReleaseNotes,
} from "../releaseNotes.ts";
import type { UiRuntimeCore } from "../runtime.ts";

export function configReleaseNotesRoutes(runtime: UiRuntimeCore, router: Router): void {
  /** A release does not change once published: a version fetched once is kept for the process. */
  const fetched = new Map<string, ReleaseNotes>();

  /**
   * Roadmap 10.15: the running version's notes and the ones before it, read
   * from the CHANGELOG.md shipped with the build — no network.
   */
  router.get("/config/release-notes", (_req, res) => {
    const currentVersion = runtime.updateCheck.state().currentVersion;
    res.json({
      currentVersion,
      releases: readBundledReleaseNotes(currentVersion, runtime.logger),
    });
  });

  /**
   * Roadmap 10.15: the notes of the newer version the update check found,
   * from its GitHub release. Asked only when the operator opens the badge,
   * and only with the check on — the same consent 15.11a asks for. GitHub
   * not answering is `sections: null` with the link, never an error.
   */
  router.get("/config/update-check/notes", async (_req, res) => {
    const enabled = readSettings(runtime.db, runtime.logger).updateCheckEnabled;
    const state = runtime.updateCheck.state();
    if (!enabled || state.status !== "available" || state.latestVersion === null) {
      res.status(404).json({ error: { message: "no newer version is known" } });
      return;
    }
    const version = state.latestVersion;
    let notes = fetched.get(version) ?? null;
    if (notes === null) {
      notes = await fetchReleaseNotes({ version, fetch: globalThis.fetch, logger: runtime.logger });
      if (notes !== null) fetched.set(version, notes);
    }
    res.json({
      version,
      url: releasePageUrl(version),
      date: notes?.date ?? null,
      sections: notes?.sections ?? null,
    });
  });
}
