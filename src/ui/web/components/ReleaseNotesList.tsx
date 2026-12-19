import { useTranslation } from "react-i18next";
import { formatDay } from "@/lib/format.ts";
import { surfaceLabel } from "@/lib/releaseNotes.ts";
import { cn } from "@/lib/utils.ts";
import type { ReleaseNoteSection, ReleaseNotes } from "@/lib/types.ts";

/**
 * One release's notes, grouped by surface the way CHANGELOG.md groups them —
 * roadmap 10.15. Shared by the Overview card, the rail's panel and the update
 * badge, so all three read the same.
 */
export function ReleaseNoteSections({ sections }: { sections: readonly ReleaseNoteSection[] }) {
  return (
    <div className="flex flex-col gap-3">
      {sections.map((section) => (
        <div key={section.surface} className="flex flex-col gap-1">
          <h4 className="text-xs text-muted-foreground">{surfaceLabel(section.surface)}</h4>
          <ul className="flex flex-col gap-1">
            {section.items.map((item) => (
              <li key={item.text} className="text-sm leading-relaxed">
                {item.text}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Version and date on one line, mono like every other version in the dashboard. */
export function ReleaseHeading({ release, current }: { release: ReleaseNotes; current?: boolean }) {
  const { t, i18n } = useTranslation();
  return (
    <h3 className="flex items-baseline gap-2">
      <span className="font-mono text-sm">{release.version}</span>
      {current === true && <span className="text-xs text-muted-foreground">{t("whats-new.in-use")}</span>}
      {release.date !== null && (
        <span className="font-mono text-xs text-muted-foreground">{formatDay(i18n.language, release.date)}</span>
      )}
    </h3>
  );
}

/**
 * Several releases, newest first. `columns` lays them side by side (the
 * Overview card); otherwise they stack with a divider (the side panel).
 */
export function ReleaseNotesList({
  releases,
  currentVersion,
  columns = false,
}: {
  releases: readonly ReleaseNotes[];
  currentVersion?: string;
  columns?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn(columns ? "grid grid-cols-1 gap-6 md:grid-cols-2" : "flex flex-col divide-y divide-border")}>
      {releases.map((release) => (
        <section key={release.version} className={cn("flex flex-col gap-3", !columns && "py-5 first:pt-0 last:pb-0")}>
          <ReleaseHeading release={release} current={release.version === currentVersion} />
          {release.sections.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("whats-new.nothing-visible")}</p>
          ) : (
            <ReleaseNoteSections sections={release.sections} />
          )}
        </section>
      ))}
    </div>
  );
}
