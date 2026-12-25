import type { InstallMethod } from "@/lib/types.ts";

/** The ways to run the UI edition an update command exists for — roadmap 10.14. */
export const UPDATE_METHODS = ["compose", "run", "helm", "kubectl", "source"] as const;
export type UpdateMethod = (typeof UPDATE_METHODS)[number];

const IMAGE = "ghcr.io/devmanfre/isitdown";

/** The likeliest method for what the server could tell; the operator can pick another. */
export function likelyMethod(installed: InstallMethod | undefined): UpdateMethod {
  if (installed === "kubernetes") return "helm";
  return installed === "source" ? "source" : "compose";
}

/**
 * The names are the ones this repository ships: the compose profile, the
 * `isitdown-ui` container, the chart's path and `deploy/k8s/ui.yaml`'s
 * Deployment. On a cluster the version is pinned, because `ui-latest` with
 * `IfNotPresent` would keep the image the node already has.
 */
export function updateCommand(method: UpdateMethod, version: string): string {
  switch (method) {
    case "compose":
      return "docker compose --profile ui pull\ndocker compose --profile ui up -d";
    case "run":
      return `docker pull ${IMAGE}:ui-latest\ndocker stop isitdown-ui\ndocker rm isitdown-ui`;
    case "helm":
      return `helm upgrade isitdown deploy/helm/isitdown --reuse-values --set image.tag=ui-v${version}`;
    case "kubectl":
      return `kubectl set image deployment/isitdown-ui isitdown=${IMAGE}:ui-v${version}`;
    case "source":
      return "git pull\nnpm ci\nnpm run build:ui";
  }
}
