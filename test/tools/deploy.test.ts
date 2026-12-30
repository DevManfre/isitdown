import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, parseAllDocuments } from "yaml";
import { loadConfig } from "../../src/light/config/loadConfig.ts";
import { buildUiRuntime } from "../../src/ui/runtime.ts";
import { createLogger } from "../../src/core/logger.ts";
import { packagedUnit } from "../../tools/build-packages.mjs";

/**
 * The Kubernetes manifests and the Helm chart — roadmap 6.5.
 *
 * Nothing here talks to a cluster, and nothing here runs `helm`: this asserts
 * the properties that are wrong in a way a cluster would only tell you about at
 * 3am. Two replicas quietly running two pollers against one volume, a probe
 * pointed at the liveness path so a provider's outage restarts the pod, a
 * `config.yml` in a ConfigMap that the Light edition's own loader rejects, or a
 * template reading a value that `values.yaml` does not declare.
 */

const root = new URL("../../", import.meta.url);
const read = (path: string): Promise<string> => readFile(new URL(path, root), "utf8");

interface Manifest {
  kind: string;
  metadata: { name: string };
  spec?: Record<string, any>;
  data?: Record<string, string>;
  stringData?: Record<string, string>;
}

async function manifests(file: string): Promise<Manifest[]> {
  return parseAllDocuments(await read(`deploy/k8s/${file}`))
    .map((document) => document.toJS() as Manifest | null)
    .filter((document): document is Manifest => document !== null);
}

const kindOf = (documents: Manifest[], kind: string): Manifest | undefined =>
  documents.find((document) => document.kind === kind);

for (const edition of ["ui", "light"] as const) {
  test(`the ${edition} manifests run exactly one pod, and replace rather than roll it`, async () => {
    const deployment = kindOf(await manifests(`${edition}.yaml`), "Deployment");

    assert.equal(deployment?.spec?.["replicas"], 1, "a second replica is a second poller on one volume");
    // A ReadWriteOnce volume cannot be held by the old pod and the new one at
    // once, so a rolling update would stall waiting for itself.
    assert.equal(deployment?.spec?.["strategy"]?.type, "Recreate");
  });

  test(`the ${edition} manifests keep the data volume the state lives in`, async () => {
    const documents = await manifests(`${edition}.yaml`);
    const deployment = kindOf(documents, "Deployment");
    const container = deployment?.spec?.["template"].spec.containers[0];

    assert.ok(kindOf(documents, "PersistentVolumeClaim") !== undefined, "no claim for /app/data");
    assert.deepEqual(
      container.volumeMounts.find((mount: { mountPath: string }) => mount.mountPath === "/app/data")
        ?.mountPath,
      "/app/data",
    );
    assert.match(container.image, new RegExp(`^ghcr\\.io/devmanfre/isitdown:${edition}-`));
  });

  test(`the ${edition} manifests run as a non-root user, as the image does`, async () => {
    const deployment = kindOf(await manifests(`${edition}.yaml`), "Deployment");
    const security = deployment?.spec?.["template"].spec.securityContext;

    assert.equal(security.runAsNonRoot, true);
    assert.equal(security.runAsUser, 1000);
  });
}

test("the UI manifests probe liveness and readiness at the two paths that mean different things", async () => {
  const deployment = kindOf(await manifests("ui.yaml"), "Deployment");
  const container = deployment?.spec?.["template"].spec.containers[0];

  // Roadmap 6.9: a provider being unreachable must never restart the pod, and a
  // pod whose cycles are failing must not be sent traffic.
  assert.equal(container.livenessProbe.httpGet.path, "/health");
  assert.equal(container.readinessProbe.httpGet.path, "/ready");
  assert.equal(kindOf(await manifests("ui.yaml"), "Service")?.spec?.["ports"][0].targetPort, "http");
});

test("the Light manifests have no Service: that edition serves nothing", async () => {
  const documents = await manifests("light.yaml");

  assert.equal(kindOf(documents, "Service"), undefined);
  const container = documents.find((document) => document.kind === "Deployment")?.spec?.["template"].spec
    .containers[0];
  // Its probe is the image's own healthcheck script, since there is no port.
  assert.deepEqual(container.livenessProbe.exec.command, ["node", "dist/light/healthcheck.js"]);
});

test("the config.yml in the Light ConfigMap is one the Light edition's own loader accepts", async () => {
  const configMap = kindOf(await manifests("light.yaml"), "ConfigMap");
  const source = configMap?.data?.["config.yml"];
  assert.ok(source !== undefined, "no config.yml in the ConfigMap");

  // Through the loader itself rather than the schema: a manifest that ships a
  // file the container would refuse to start on is worse than no manifest.
  const dir = await mkdtemp(join(tmpdir(), "isitdown-k8s-"));
  const path = join(dir, "config.yml");
  await writeFile(path, source);
  const config = await loadConfig(path, { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "c" });

  assert.ok(config.services.length > 0);
});

test("no credential is written as a literal in a ConfigMap", async () => {
  for (const file of ["ui.yaml", "light.yaml"]) {
    for (const document of await manifests(file)) {
      if (document.kind !== "ConfigMap") continue;
      for (const value of Object.values(document.data ?? {})) {
        // A ConfigMap is readable by anything that can read the namespace, so a
        // credential in one belongs in the Secret as a `${VAR}` reference.
        assert.doesNotMatch(value, /botToken:\s*"(?!\$\{)/, `${file} carries a literal token`);
      }
    }
  }
});

test("the chart declares itself, and its appVersion is the floating tag the images publish", async () => {
  const chart = parse(await read("deploy/helm/isitdown/Chart.yaml")) as Record<string, unknown>;

  assert.equal(chart["apiVersion"], "v2");
  assert.equal(chart["name"], "isitdown");
  assert.match(String(chart["version"]), /^\d+\.\d+\.\d+$/);
  // The templates build `<edition>-<appVersion>` when `image.tag` is empty, and
  // the published images are `ui-latest` / `light-latest`.
  assert.equal(chart["appVersion"], "latest");
});

test("the chart's values cover every value its templates read", async () => {
  const values = parse(await read("deploy/helm/isitdown/values.yaml")) as Record<string, unknown>;
  const dir = new URL("deploy/helm/isitdown/templates/", root);
  const files = await readdir(dir);

  const at = (path: string[]): unknown =>
    path.reduce<unknown>(
      (node, key) => (node !== null && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined),
      values,
    );

  for (const file of files) {
    const source = await readFile(new URL(file, dir), "utf8");
    for (const [, path] of source.matchAll(/\.Values\.([A-Za-z0-9_.]+)/g)) {
      const keys = path.replace(/\.$/, "").split(".");
      assert.notEqual(
        at(keys),
        undefined,
        `${file} reads .Values.${path}, which values.yaml does not declare`,
      );
    }
  }
});

test("the chart's default config.yml is one the Light edition's own loader accepts", async () => {
  const values = parse(await read("deploy/helm/isitdown/values.yaml")) as { config: string };

  const dir = await mkdtemp(join(tmpdir(), "isitdown-helm-"));
  const path = join(dir, "config.yml");
  await writeFile(path, values.config);
  const config = await loadConfig(path, { TELEGRAM_BOT_TOKEN: "t", TELEGRAM_CHAT_ID: "c" });

  assert.ok(config.services.length > 0);
});

test("the chart's default config.yml, mounted as the UI edition's seed, seeds an empty database", async () => {
  const values = parse(await read("deploy/helm/isitdown/values.yaml")) as { config: string; seed: boolean };
  assert.equal(values.seed, false, "seeding is opt-in");

  const dir = await mkdtemp(join(tmpdir(), "isitdown-helm-seed-"));
  const path = join(dir, "seed.yml");
  await writeFile(path, values.config);
  const runtime = await buildUiRuntime({
    dbPath: join(dir, "isitdown.db"),
    env: { SEED_CONFIG: path },
    logger: createLogger("error", () => {}),
  });
  try {
    assert.ok(runtime.listAllServices().length > 0);
  } finally {
    await runtime.close();
  }
});

test("the chart never renders two of anything that writes the same volume", async () => {
  const deployment = await read("deploy/helm/isitdown/templates/deployment.yaml");
  const values = parse(await read("deploy/helm/isitdown/values.yaml")) as { replicaCount: number };

  assert.equal(values.replicaCount, 1);
  assert.match(deployment, /type: Recreate/);
});

test("the chart gives a Light edition with lightHttpPort the UI edition's probes and Service", async () => {
  // Roadmap 11.1. No `helm` here, so this pins the wiring rather than a render:
  // off by default, and every HTTP-only piece gated on the same helper.
  const values = parse(await read("deploy/helm/isitdown/values.yaml")) as { lightHttpPort: string };
  assert.equal(values.lightHttpPort, "");

  const helpers = await read("deploy/helm/isitdown/templates/_helpers.tpl");
  assert.match(helpers, /define "isitdown.servesHttp"[\s\S]*or \(eq \.Values\.edition "ui"\) \.Values\.lightHttpPort/);

  const deployment = await read("deploy/helm/isitdown/templates/deployment.yaml");
  assert.equal(deployment.match(/if include "isitdown\.servesHttp" \./g)?.length, 2, "ports and probes");
  assert.match(deployment, /name: LIGHT_HTTP_PORT/);
  const service = await read("deploy/helm/isitdown/templates/service.yaml");
  assert.match(service, /^\{\{- if include "isitdown\.servesHttp" \. \}\}/);
});

/**
 * The systemd unit — ALE-148. Same idea as the manifests above: nothing here
 * starts systemd, it pins what would only fail on the operator's server.
 */
const unitDirectives = async (): Promise<Map<string, string[]>> => {
  const directives = new Map<string, string[]>();
  for (const line of (await read("deploy/systemd/isitdown.service")).split("\n")) {
    const match = /^([A-Za-z]+)=(.*)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    directives.set(match[1], [...(directives.get(match[1]) ?? []), match[2]]);
  }
  return directives;
};

test("the systemd unit reads and writes where its own directories are", async () => {
  const unit = await unitDirectives();
  const env = new Map(
    (unit.get("Environment") ?? []).map((pair) => pair.split("=", 2) as [string, string]),
  );
  // ProtectSystem=strict leaves only StateDirectory= writable: a DATA_PATH
  // anywhere else is a service that starts and then fails its first write.
  assert.equal(unit.get("StateDirectory")?.[0], "isitdown");
  assert.equal(env.get("DATA_PATH"), "/var/lib/isitdown/state.json");
  assert.equal(unit.get("ConfigurationDirectory")?.[0], "isitdown");
  assert.equal(env.get("CONFIG_PATH"), "/etc/isitdown/config.yml");
  // The file `npm run build:light` produces: outDir dist, rootDir src.
  assert.match(unit.get("ExecStart")?.[0] ?? "", / \/opt\/isitdown\/dist\/light\/index\.js$/);
  // `systemctl reload` is the hot reload of roadmap 11.2, which listens for HUP.
  assert.match(unit.get("ExecReload")?.[0] ?? "", /kill -HUP \$MAINPID$/);
  assert.match(await read("src/light/index.ts"), /process\.on\("SIGHUP"/);
});

test("the systemd unit never denies the writable-executable memory V8's JIT needs", async () => {
  const unit = await unitDirectives();
  assert.equal(unit.get("MemoryDenyWriteExecute"), undefined);
  assert.deepEqual(unit.get("DynamicUser"), ["yes"]);
  assert.deepEqual(unit.get("NoNewPrivileges"), ["yes"]);
  assert.deepEqual(unit.get("ProtectSystem"), ["strict"]);
});

test("every credential the systemd unit suggests is a secret the NAME_FILE convention reads", async () => {
  const { SECRET_ENV_VARS } = await import("../../src/core/secretEnv.ts");
  const text = await read("deploy/systemd/isitdown.service");
  const suggested = [...text.matchAll(/Environment=([A-Z0-9_]+)_FILE=%d\//g)].map((match) => match[1]);
  assert.ok(suggested.length > 0, "the unit shows at least one credential");
  for (const name of suggested) {
    assert.ok((SECRET_ENV_VARS as readonly string[]).includes(name ?? ""), `${name} is not in SECRET_ENV_VARS`);
  }
});

/**
 * The .deb and .rpm — ALE-150. Building them needs nfpm and the network, which
 * the release workflow has; what is pinned here is what would build fine and
 * then break on the operator's machine.
 */
test("the packages ship the repository's unit, with only its paths moved", async () => {
  const unit = await read("deploy/systemd/isitdown.service");
  const packaged = packagedUnit(unit).split("\n");
  const changed = unit.split("\n").flatMap((line, i) => (line === packaged[i] ? [] : [packaged[i]]));
  assert.deepEqual(changed, ["ExecStart=/usr/lib/isitdown/bin/node /usr/lib/isitdown/dist/light/index.js"]);
  assert.throws(() => packagedUnit("[Service]\nExecStart=/usr/bin/other\n"), /no longer contains/);
});

test("the packages never start the service nor own a config.yml", async () => {
  const nfpm = parse(await read("deploy/packages/nfpm.yaml")) as {
    contents: { dst: string }[];
    scripts: Record<string, string>;
  };
  const owned = nfpm.contents.map((entry) => entry.dst);
  assert.ok(owned.includes("/etc/isitdown/config.example.yml"));
  // An owned config.yml would be replaced, or asked about, on every upgrade.
  assert.ok(!owned.includes("/etc/isitdown/config.yml"));
  // Only the commands: the message it prints does name `systemctl enable --now`.
  const postinstall = (await read("deploy/packages/postinstall.sh")).replace(/<<'EOF'[\s\S]*?\nEOF/, "");
  assert.doesNotMatch(postinstall, /systemctl (enable|start|restart)/);
  assert.match(postinstall, /systemctl try-restart/);
});

/**
 * The homelab templates — ALE-153, ALE-154, ALE-155. Each platform validates its
 * own format; what is pinned here is what those validators cannot know: the
 * image's paths, and that a dashboard put on a domain never starts without a
 * login or under a name it would refuse writes for.
 */
interface Service {
  image: string;
  user?: string;
  environment?: Record<string, string> | string[];
  volumes?: (string | { source: string; target: string })[];
}

const envOf = (service: Service | undefined): Map<string, string> => {
  const env = service?.environment ?? {};
  const pairs = Array.isArray(env) ? env.map((line) => line.split(/=(.*)/s).slice(0, 2)) : Object.entries(env);
  return new Map(pairs.map(([key, value]) => [String(key), String(value ?? "")]));
};

const composeTemplates = [
  { file: "casaos/docker-compose.yml", service: "isitdown", onDomain: false },
  { file: "umbrel/isitdown/docker-compose.yml", service: "server", onDomain: false },
  { file: "synology/docker-compose.yml", service: "isitdown", onDomain: false },
  { file: "coolify/isitdown.yaml", service: "isitdown", onDomain: true },
  { file: "dokploy/isitdown/docker-compose.yml", service: "isitdown", onDomain: true },
  { file: "caprover/isitdown.yml", service: "$$cap_appname", onDomain: true },
];

for (const { file, service: name, onDomain } of composeTemplates) {
  test(`${file} runs the UI image, keeps its data and knows its host names`, async () => {
    const template = parse(await read(`deploy/${file}`)) as { services: Record<string, Service> };
    const service = template.services[name];
    assert.match(service?.image ?? "", /^ghcr\.io\/devmanfre\/isitdown:(ui-|\$\$cap_isitdown_version$)/);
    const targets = (service?.volumes ?? []).map((volume) =>
      typeof volume === "string" ? volume.split(":").at(-1) : volume.target,
    );
    assert.ok(targets.includes("/app/data"), "the SQLite database is on a volume");
    const env = envOf(service);
    assert.ok(env.has("ALLOWED_HOSTS"), "opened by name, the dashboard refuses writes without it");
    if (onDomain) assert.notEqual(env.get("DASHBOARD_PASSPHRASE") ?? "", "", "public, so never without a login");
  });
}

test("each store template names one version, in its image and in its metadata", async () => {
  const yaml = async (file: string) => parse(await read(`deploy/${file}`)) as Record<string, any>;
  const casa = await yaml("casaos/docker-compose.yml");
  assert.ok(casa["services"].isitdown.image.endsWith(`:ui-v${casa["x-casaos"].version}`));

  const umbrel = await yaml("umbrel/isitdown/docker-compose.yml");
  const umbrelVersion = (await yaml("umbrel/isitdown/umbrel-app.yml"))["version"];
  assert.ok(umbrel["services"].server.image.includes(`:ui-v${umbrelVersion}@sha256:`));

  const dokploy = await yaml("dokploy/isitdown/docker-compose.yml");
  const meta = JSON.parse(await read("deploy/dokploy/isitdown/meta.json")) as { version: string };
  assert.ok(dokploy["services"].isitdown.image.endsWith(`:ui-v${meta.version}`));

  const values = await yaml("truenas/isitdown/ix_values.yaml");
  const appVersion = (await yaml("truenas/isitdown/app.yaml"))["app_version"];
  assert.ok(values["images"].image.tag.startsWith(`${appVersion}@sha256:`));

  // CapRover has no version of its own, only the tag it offers by default; all
  // five move in one go (tools/bump-templates.mjs), so they name the same one.
  const caprover = (await yaml("caprover/isitdown.yml"))["caproverOneClickApp"];
  const capVersion = caprover.variables.find((v: { id: string }) => v.id === "$$cap_isitdown_version");
  const tags = [`ui-v${casa["x-casaos"].version}`, `ui-v${umbrelVersion}`, `ui-v${meta.version}`, appVersion];
  assert.deepEqual(tags, tags.map(() => capVersion.defaultValue));
});

test("the Portainer template is a v3 container template for the UI image", async () => {
  const { version, templates } = JSON.parse(await read("deploy/portainer/templates.json")) as {
    version: string;
    templates: { type: number; image: string; ports: string[]; volumes: { container: string }[]; env: { name: string }[] }[];
  };
  assert.equal(version, "3");
  const [template] = templates;
  assert.equal(template?.type, 1);
  assert.equal(template?.image, "ghcr.io/devmanfre/isitdown:ui-latest");
  assert.deepEqual(template?.ports, ["3000:3000/tcp"]);
  assert.deepEqual(template?.volumes, [{ container: "/app/data" }]);
  assert.deepEqual(template?.env.map((variable) => variable.name), ["DASHBOARD_PASSPHRASE", "ALLOWED_HOSTS"]);
});
