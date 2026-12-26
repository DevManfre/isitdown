import { existsSync } from "node:fs";

/** What can be told from inside the process, and no more — see {@link detectInstallMethod}. */
export type InstallMethod = "kubernetes" | "container" | "source";

/** Docker writes the first, Podman the second. */
const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

/**
 * Roadmap 10.14: how this instance is running, so the dashboard can offer the
 * update command that fits. Compose and `docker run` look the same from
 * inside a container, and so do Helm and plain manifests from inside a pod:
 * telling them apart takes the Docker socket or the cluster API, which is a
 * privilege this is not worth. The dashboard starts from this and lets the
 * operator pick.
 */
export function detectInstallMethod(
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): InstallMethod {
  // First: a pod on a Docker runtime has the container marker too.
  if (env["KUBERNETES_SERVICE_HOST"]) return "kubernetes";
  return CONTAINER_MARKERS.some((path) => exists(path)) ? "container" : "source";
}
