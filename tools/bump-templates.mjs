// Points the app-store templates under deploy/ at a published UI image —
// docs/docker.md §4.15. Umbrel and TrueNAS pin the digest beside the tag, and a
// digest exists only once the image is pushed: this runs after a release, never
// in the commit that bumps the version.
//
// CLI: node tools/bump-templates.mjs [<X.Y.Z>]
// With no version, the one in package.json.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const IMAGE = "ghcr.io/devmanfre/isitdown";
const TAG = String.raw`ui-v\d+\.\d+\.\d+`;
const DIGEST = "sha256:[0-9a-f]{64}";

/** @typedef {{ version: string, digest: string }} Release */

/**
 * Every place a version is pinned. Text and not parsed YAML, so the comments
 * and the layout each store's linter wants survive.
 *
 * @type {readonly { file: string, pattern: RegExp, value: (release: Release) => string }[]}
 */
const PINS = [
  { file: "casaos/docker-compose.yml", pattern: new RegExp(`(?<=image: ${IMAGE}:)${TAG}$`, "gm"), value: tag },
  { file: "casaos/docker-compose.yml", pattern: /(?<=^ {2}version: ")\d+\.\d+\.\d+(?="$)/gm, value: bare },
  { file: "umbrel/isitdown/docker-compose.yml", pattern: new RegExp(`(?<=image: ${IMAGE}:)${TAG}@${DIGEST}$`, "gm"), value: pinned },
  { file: "umbrel/isitdown/umbrel-app.yml", pattern: /(?<=^version: ")\d+\.\d+\.\d+(?="$)/gm, value: bare },
  { file: "truenas/isitdown/ix_values.yaml", pattern: new RegExp(`(?<=tag: ")${TAG}@${DIGEST}(?="$)`, "gm"), value: pinned },
  { file: "truenas/isitdown/app.yaml", pattern: new RegExp(`(?<=^app_version: )${TAG}$`, "gm"), value: tag },
  { file: "dokploy/isitdown/docker-compose.yml", pattern: new RegExp(`(?<=image: ${IMAGE}:)${TAG}$`, "gm"), value: tag },
  { file: "dokploy/isitdown/meta.json", pattern: /(?<=^ {2}"version": ")\d+\.\d+\.\d+(?=",$)/gm, value: bare },
  { file: "caprover/isitdown.yml", pattern: new RegExp(`(?<=defaultValue: )${TAG}$`, "gm"), value: tag },
];

/** @param {Release} release */
function bare({ version }) {
  return version;
}

/** @param {Release} release */
function tag({ version }) {
  return `ui-v${version}`;
}

/** @param {Release} release */
function pinned({ version, digest }) {
  return `ui-v${version}@${digest}`;
}

/** Replaces the one match; none or several means the template changed shape. */
function replaceOnce(file, text, pattern, replacement) {
  const count = text.match(pattern)?.length ?? 0;
  if (count !== 1) throw new Error(`deploy/${file}: expected one match for ${pattern}, found ${count}`);
  return text.replace(pattern, replacement);
}

/**
 * @param {(file: string) => string} read a file's text, by its path under deploy/
 * @param {Release} release
 * @returns {Map<string, string>} the files that change, with their new text
 */
export function bumpTemplates(read, release) {
  if (!/^\d+\.\d+\.\d+$/.test(release.version)) throw new Error(`not a version: ${release.version}`);
  if (!new RegExp(`^${DIGEST}$`).test(release.digest)) throw new Error(`not a digest: ${release.digest}`);

  /** @type {Map<string, string>} */
  const texts = new Map();
  for (const { file, pattern, value } of PINS) {
    texts.set(file, replaceOnce(file, texts.get(file) ?? read(file), pattern, value(release)));
  }
  const changed = new Map([...texts].filter(([file, text]) => text !== read(file)));

  // The TrueNAS catalog also versions the template itself, and wants a new
  // number whenever anything in the folder changes.
  if ([...changed.keys()].some((file) => file.startsWith("truenas/"))) {
    const file = "truenas/isitdown/app.yaml";
    const text = changed.get(file) ?? read(file);
    const [, major, minor, patch] = /^version: (\d+)\.(\d+)\.(\d+)$/m.exec(text) ?? [];
    changed.set(file, replaceOnce(file, text, /^version: .*$/gm, `version: ${major}.${minor}.${Number(patch) + 1}`));
  }
  return changed;
}

/** The digest of the multi-arch index, the one release.yml signed and tagged. */
function publishedDigest(version) {
  const args = ["buildx", "imagetools", "inspect", `${IMAGE}:ui-v${version}`, "--format", "{{json .Manifest}}"];
  return JSON.parse(execFileSync("docker", args, { encoding: "utf8" })).digest;
}

if (process.argv[1]?.endsWith("bump-templates.mjs")) {
  const root = new URL("../", import.meta.url);
  const version = process.argv[2] ?? JSON.parse(readFileSync(new URL("package.json", root), "utf8")).version;
  const path = (file) => new URL(`deploy/${file}`, root);
  const changed = bumpTemplates((file) => readFileSync(path(file), "utf8"), {
    version,
    digest: publishedDigest(version),
  });
  for (const [file, text] of changed) {
    writeFileSync(path(file), text);
    console.log(`deploy/${file}`);
  }
  console.log(changed.size === 0 ? `templates already at ${version}` : `templates now at ${version}`);
}
