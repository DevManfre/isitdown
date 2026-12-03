// The GitHub Actions cache is capped at 10 GB per repository and evicts the
// least recently used entry when it fills — which would be the release build's
// buildkit blobs, the one thing worth keeping. This picks what is safe to drop:
//
// - `--pr <n>`: every cache of refs/pull/<n>/merge (and /head). A closed pull
//   request's caches are unreachable from any other ref.
// - default (weekly sweep): every cache of a tag ref, and all but the newest
//   `cache-trivy-<date>` and `node-cache-…-<lockfile hash>` per ref. Everything
//   else (buildkit-*, index-*, playwright-*, trivy-binary-*, codeql-*) is never
//   selected.
//
// Selection is pure (`plan`); the CLI lists via `gh api`, prints, and deletes
// unless `--dry-run`.
//
// CLI: GH_TOKEN=… node tools/cache-prune.mjs [--pr <n>] [--dry-run]
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Entries younger than this are left alone: a build may be about to read them. */
export const MIN_AGE_MS = 60 * 60 * 1000;

const TRIVY_DB = /^cache-trivy-\d{4}-\d{2}-\d{2}$/;
const NODE_CACHE = /^(node-cache-.+)-[0-9a-f]{40,}$/;

export const isTagRef = (ref) => /^refs\/(heads\/)?(refs\/)?tags\//.test(ref);
export const isPullRef = (ref, n) => (n === undefined ? /^refs\/pull\/\d+\//.test(ref) : ref === `refs/pull/${n}/merge` || ref === `refs/pull/${n}/head`);

/** The family an entry rotates in (null: not one this tool prunes). Same family + same ref = older copies are dead weight. */
export function family(key) {
  if (TRIVY_DB.test(key)) return "cache-trivy-";
  return NODE_CACHE.exec(key)?.[1] ?? null;
}

/**
 * @param {{id:number,key:string,ref:string,sizeInBytes:number,createdAt:string}[]} caches
 * @param {{pr?:number, now?:number}} [options]
 * @returns {{cache: object, reason: string}[]}
 */
export function plan(caches, { pr, now = Date.now() } = {}) {
  const old = caches.filter((cache) => now - Date.parse(cache.createdAt) >= MIN_AGE_MS);
  if (pr !== undefined) return old.filter((cache) => isPullRef(cache.ref, pr)).map((cache) => ({ cache, reason: `pull request #${pr} closed` }));

  const picked = new Map();
  for (const cache of old) if (isTagRef(cache.ref)) picked.set(cache.id, { cache, reason: "tag ref" });

  const groups = new Map();
  for (const cache of caches) {
    const name = family(cache.key);
    if (!name || isTagRef(cache.ref)) continue;
    const id = `${cache.ref}\u0000${name}`;
    groups.set(id, [...(groups.get(id) ?? []), cache]);
  }
  for (const members of groups.values()) {
    const [newest, ...rest] = [...members].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id);
    for (const cache of rest) if (old.includes(cache)) picked.set(cache.id, { cache, reason: `superseded by ${newest.key}` });
  }
  return [...picked.values()];
}

const gib = (bytes) => (bytes / 1024 ** 3).toFixed(2);

export function summarize(picks) {
  const lines = picks.map(({ cache, reason }) => `${cache.ref}  ${cache.key}  ${(cache.sizeInBytes / 1024 ** 2).toFixed(1)} MB  (${reason})`);
  const total = picks.reduce((sum, { cache }) => sum + cache.sizeInBytes, 0);
  lines.push(`${picks.length} cache(s), ${gib(total)} GB`);
  return lines.join("\n");
}

function gh(args) {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function listCaches() {
  const raw = gh(["api", "--paginate", "repos/{owner}/{repo}/actions/caches?per_page=100", "--jq", ".actions_caches[]"]);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .map((cache) => ({ id: cache.id, key: cache.key, ref: cache.ref, sizeInBytes: cache.size_in_bytes, createdAt: cache.created_at }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const at = args.indexOf("--pr");
  const pr = at === -1 ? undefined : Number(args[at + 1]);
  if (at !== -1 && !Number.isInteger(pr)) throw new Error("--pr needs a pull request number");

  const picks = plan(listCaches(), { pr });
  console.log(summarize(picks));
  if (dryRun) console.log("dry run: nothing deleted");
  else for (const { cache } of picks) gh(["api", "-X", "DELETE", `repos/{owner}/{repo}/actions/caches/${cache.id}`]);
}
