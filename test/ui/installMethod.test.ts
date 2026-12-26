import assert from "node:assert/strict";
import { test } from "node:test";
import { detectInstallMethod } from "../../src/ui/installMethod.ts";

const files = (...present: string[]) => (path: string): boolean => present.includes(path);

const cases: { name: string; env: NodeJS.ProcessEnv; present: string[]; expected: string }[] = [
  { name: "nothing around the process is a source checkout", env: {}, present: [], expected: "source" },
  { name: "Docker leaves /.dockerenv", env: {}, present: ["/.dockerenv"], expected: "container" },
  { name: "Podman leaves /run/.containerenv", env: {}, present: ["/run/.containerenv"], expected: "container" },
  { name: "a pod has the API server's address", env: { KUBERNETES_SERVICE_HOST: "10.0.0.1" }, present: [], expected: "kubernetes" },
  {
    name: "a pod on a Docker runtime is still a pod",
    env: { KUBERNETES_SERVICE_HOST: "10.0.0.1" },
    present: ["/.dockerenv"],
    expected: "kubernetes",
  },
  { name: "an empty variable is not a cluster", env: { KUBERNETES_SERVICE_HOST: "" }, present: ["/.dockerenv"], expected: "container" },
];

for (const { name, env, present, expected } of cases) {
  test(`install method: ${name}`, () => {
    assert.equal(detectInstallMethod(env, files(...present)), expected);
  });
}
