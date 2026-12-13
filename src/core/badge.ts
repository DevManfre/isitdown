import type { OverallStatus } from "./types.ts";

/**
 * The status badge both editions serve (roadmap 4.8, and the Light edition's
 * optional HTTP surface, roadmap 11.1): an SVG in Shields' own shape, drawn
 * here with no network access so an instance behind no outbound internet can
 * still serve one.
 */

/**
 * Badge colours by severity, in Shields' own palette so a row of badges from
 * different services still reads as one row. `unknown` is grey rather than
 * green: a provider we have never read is not a provider that is fine.
 */
export const BADGE_COLORS: Record<OverallStatus, string> = {
  operational: "#3fb950",
  degraded: "#d29922",
  partial_outage: "#db6d28",
  major_outage: "#f85149",
  unknown: "#8b949e",
};

/** Label text per severity. Deliberately English: a badge has no request locale worth reading. */
export const BADGE_LABELS: Record<OverallStatus, string> = {
  operational: "operational",
  degraded: "degraded",
  partial_outage: "partial outage",
  major_outage: "major outage",
  unknown: "unknown",
};

/**
 * Shields' own width heuristic: a 7px average advance per character plus
 * padding. It is an estimate — the real answer needs font metrics — and it is
 * the same estimate Shields makes, which is why their badges have looked like
 * this for a decade.
 */
const textWidth = (text: string): number => Math.round(text.length * 6.5) + 20;

const escapeXml = (text: string): string =>
  text.replace(/[<>&"']/g, (character) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[character] ?? character,
  );

/**
 * A flat badge, written out rather than fetched from shields.io: the endpoint
 * has to work on an instance with no outbound internet access, and it is forty
 * lines of SVG.
 */
export function renderBadge(label: string, message: string, color: string): string {
  const labelWidth = textWidth(label);
  const messageWidth = textWidth(message);
  const total = labelWidth + messageWidth;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(message)}">
  <title>${escapeXml(label)}: ${escapeXml(message)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r"><rect width="${total}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="#555"/>
    <rect x="${labelWidth}" width="${messageWidth}" height="20" fill="${color}"/>
    <rect width="${total}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(label)}</text>
    <text x="${labelWidth / 2}" y="14">${escapeXml(label)}</text>
    <text x="${labelWidth + messageWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escapeXml(message)}</text>
    <text x="${labelWidth + messageWidth / 2}" y="14">${escapeXml(message)}</text>
  </g>
</svg>
`;
}

/** The worst reading in the fleet, which is what a single-badge summary has to say. */
const RANK: OverallStatus[] = ["unknown", "operational", "degraded", "partial_outage", "major_outage"];

export const worstStatus = (statuses: OverallStatus[]): OverallStatus =>
  statuses.reduce<OverallStatus>(
    (found, status) => (RANK.indexOf(status) > RANK.indexOf(found) ? status : found),
    "unknown",
  );

