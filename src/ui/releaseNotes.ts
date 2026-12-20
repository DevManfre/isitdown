import { readFileSync } from "node:fs";
import { z } from "zod";
import { USER_AGENT } from "../core/http.ts";
import type { Logger } from "../core/logger.ts";

/**
 * Roadmap 10.15: "what's new in this version". Two sources, one shape.
 *
 * - The running version's notes come from CHANGELOG.md, which ships next to
 *   `package.json` in the image — read from disk, so they are there offline.
 * - The notes of a newer version, when the update check (15.11a) has found
 *   one, come from its GitHub release. That body is written by the same
 *   `renderNotes` (tools/release-notes.mjs) as a CHANGELOG section, so one
 *   parser reads both.
 */

export interface ReleaseNoteItem {
  emoji: string;
  text: string;
}

export interface ReleaseNoteSection {
  /** The commit TITLE the release groups by: `UI`, `FEEDS`, `NOTIFIERS`. */
  surface: string;
  items: ReleaseNoteItem[];
}

export interface ReleaseNotes {
  version: string;
  /** YYYY-MM-DD, or null when the source does not say. */
  date: string | null;
  sections: ReleaseNoteSection[];
}

/**
 * Only what an operator can notice: a feature, a fix, a speed-up. Version
 * bumps, tests, docs and tooling are in the full changelog for whoever wants
 * them. Both spellings of ⚡ (with and without the variation selector).
 */
const VISIBLE = new Set(["✨", "🐛", "⚡", "⚡️"]);

const SECTION = /^###\s+(.+?)\s*$/u;
const ITEM = /^-\s+(\S+)\s+(.+?)\s*$/u;
const RELEASE = /^##\s+v?(\d+\.\d+\.\d+)(?:\s+—\s+(\d{4}-\d{2}-\d{2}))?\s*$/u;

/** Upper case first letter, the rest as written: "seed providers…" → "Seed providers…". */
function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The `### SURFACE` / `- <emoji> <text>` body of one release, visible items
 * only. A section left with nothing visible is dropped, so is anything that
 * is not one of those two line shapes.
 */
export function parseNotesBody(markdown: string): ReleaseNoteSection[] {
  const sections: ReleaseNoteSection[] = [];
  for (const line of markdown.split("\n")) {
    const surface = SECTION.exec(line)?.[1];
    if (surface !== undefined) {
      sections.push({ surface, items: [] });
      continue;
    }
    const [, emoji = "", text = ""] = ITEM.exec(line) ?? [];
    const current = sections.at(-1);
    if (current === undefined || !VISIBLE.has(emoji)) continue;
    current.items.push({ emoji, text: sentence(text) });
  }
  return sections.filter((section) => section.items.length > 0);
}

/** Every `## vX.Y.Z — date` section of CHANGELOG.md, newest first, as written. */
export function parseChangelog(markdown: string): ReleaseNotes[] {
  const releases: ReleaseNotes[] = [];
  let header: { version: string; date: string | null } | null = null;
  let body: string[] = [];
  const flush = () => {
    if (header !== null) releases.push({ ...header, sections: parseNotesBody(body.join("\n")) });
  };
  for (const line of markdown.split("\n")) {
    const release = RELEASE.exec(line);
    if (release === null) {
      body.push(line);
      continue;
    }
    flush();
    header = { version: release[1] ?? "", date: release[2] ?? null };
    body = [];
  }
  flush();
  return releases;
}

type Triple = [number, number, number];

function triple(version: string): Triple | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Negative, zero or positive like `Array.sort`; a non-semver side sorts lowest. */
export function compareVersions(a: string, b: string): number {
  const left = triple(a);
  const right = triple(b);
  if (left === null || right === null) return (left === null ? 0 : 1) - (right === null ? 0 : 1);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** How many past versions the dashboard's "What's new" panel lists. */
export const RELEASES_SHOWN = 10;

/**
 * CHANGELOG.md sits two levels above this file both in the source tree
 * (`src/ui/` → repo root, for `dev:ui`/`dev:docker`) and in the image
 * (`dist/ui/` → `/app`), so one relative path serves both.
 */
const CHANGELOG_URL = new URL("../../CHANGELOG.md", import.meta.url);

/**
 * The bundled notes up to `currentVersion`, newest first, at most
 * {@link RELEASES_SHOWN}. A missing or unreadable file is an empty list: the
 * panel then says there is nothing to show, it never breaks the dashboard.
 */
export function readBundledReleaseNotes(
  currentVersion: string,
  logger: Logger,
  read: () => string = () => readFileSync(CHANGELOG_URL, "utf8"),
): ReleaseNotes[] {
  let text: string;
  try {
    text = read();
  } catch (error) {
    logger.debug("release notes unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  return parseChangelog(text)
    .filter((release) => compareVersions(release.version, currentVersion) <= 0)
    .slice(0, RELEASES_SHOWN);
}

const GITHUB_REPOSITORY = "DevManfre/isitdown";
const REQUEST_TIMEOUT_MS = 8_000;

/** The release's page, known without asking GitHub — the fallback link. */
export function releasePageUrl(version: string): string {
  return `https://github.com/${GITHUB_REPOSITORY}/releases/tag/v${version}`;
}

const releaseSchema = z.object({
  body: z.string().nullable().default(""),
  published_at: z.string().nullable().default(null),
});

/**
 * One anonymous read of a public release, like the GHCR check it follows:
 * nothing about the instance goes with it. Any failure is `null`, never a
 * throw — the badge then offers the link alone.
 */
export async function fetchReleaseNotes(options: {
  version: string;
  fetch: typeof fetch;
  logger: Logger;
}): Promise<ReleaseNotes | null> {
  try {
    const response = await options.fetch(
      `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/tags/v${options.version}`,
      {
        headers: { accept: "application/vnd.github+json", "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) throw new Error(`github release request failed: HTTP ${response.status}`);
    const release = releaseSchema.parse(await response.json());
    return {
      version: options.version,
      date: release.published_at === null ? null : release.published_at.slice(0, 10),
      sections: parseNotesBody(release.body ?? ""),
    };
  } catch (error) {
    options.logger.debug("release notes fetch failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
