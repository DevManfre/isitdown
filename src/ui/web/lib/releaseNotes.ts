import type { ReleaseNotes } from "./types.ts";

/** Every release, not only the ten the build carries. */
export const CHANGELOG_URL = "https://github.com/DevManfre/isitdown/blob/main/CHANGELOG.md";

/** The manual's Docker page, whose §4.12 says how to upgrade — for "How to update". */
export const UPGRADE_DOCS_URL = "https://github.com/DevManfre/isitdown/blob/main/docs/docker.md";

/**
 * Roadmap 10.15. The server's `compareVersions` (src/ui/releaseNotes.ts),
 * repeated rather than imported: the dashboard bundle never reaches into the
 * server tree.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const left = parse(a);
  const right = parse(b);
  if (left === undefined || right === undefined) return (left === undefined ? 0 : 1) - (right === undefined ? 0 : 1);
  for (let i = 0; i < 3; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The releases after `seen`, up to and including `current`: everything this update brought. */
export function unseenReleases(releases: readonly ReleaseNotes[], seen: string, current: string): ReleaseNotes[] {
  return releases.filter(
    (release) => compareVersions(release.version, seen) > 0 && compareVersions(release.version, current) <= 0,
  );
}

/**
 * A commit title as a label: `FEEDS` → "Feeds", `DIFF ENGINE` → "Diff engine".
 * Up to three letters is an acronym (`UI`, `API`, `CLI`) and stays as written,
 * as do the longer ones listed below.
 * Titles are module names, not prose, so they are shown rather than translated.
 */
const ACRONYMS = new Set(["MQTT", "HTTP", "JSON", "YAML", "SMTP", "OIDC", "SQLITE"]);

export function surfaceLabel(surface: string): string {
  if (surface.length <= 3 || ACRONYMS.has(surface)) return surface;
  const lower = surface.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
