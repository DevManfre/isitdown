import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Card } from "@/components/ui/card.tsx";
import { ReleaseNotesList } from "@/components/ReleaseNotesList.tsx";
import { usePreferences, usePreferencesMutation, useReleaseNotes } from "@/hooks/queries.ts";
import { formatList } from "@/lib/format.ts";
import { CHANGELOG_URL, compareVersions, surfaceLabel, unseenReleases } from "@/lib/releaseNotes.ts";
import type { ReleaseNotes } from "@/lib/types.ts";

/**
 * "What's new in this version" — roadmap 10.15. Shown once after an update,
 * above the Overview grid, until the operator says they have seen it. The
 * version seen is an instance preference (like "while you were away"), so a
 * second browser does not replay news somebody already read.
 *
 * A fresh install gets no card: there is nothing it was updated from, so the
 * running version is recorded quietly instead.
 */
export function WhatsNewCard() {
  const { data: preferences } = usePreferences();
  const { data: notes } = useReleaseNotes();
  const save = usePreferencesMutation();
  const recorded = useRef(false);

  const seen = preferences?.seenVersion;
  const current = notes?.currentVersion;
  const unseen =
    typeof seen === "string" && current !== undefined && notes !== undefined
      ? unseenReleases(notes.releases, seen, current).filter((release) => release.sections.length > 0)
      : [];

  // Nothing to tell — a first boot, or an update with nothing an operator
  // would notice — still moves the seen version forward, once, so the next
  // update counts from here.
  const quiet =
    preferences !== undefined &&
    seen !== undefined &&
    current !== undefined &&
    (seen === null || (compareVersions(seen, current) < 0 && unseen.length === 0));
  useEffect(() => {
    if (!quiet || recorded.current || current === undefined) return;
    recorded.current = true;
    save.mutate({ seenVersion: current });
  });

  if (typeof seen !== "string" || current === undefined || unseen.length === 0) return null;
  return (
    <News
      from={seen}
      current={current}
      releases={unseen}
      onSeen={(undo) => save.mutate({ seenVersion: current }, { onError: undo })}
    />
  );
}

function News({
  from,
  current,
  releases,
  onSeen,
}: {
  from: string;
  current: string;
  releases: ReleaseNotes[];
  /** Stores the version; `undo` brings the card back if that fails. */
  onSeen: (undo: () => void) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  const count = releases.reduce((sum, r) => sum + r.sections.reduce((n, s) => n + s.items.length, 0), 0);
  const surfaces = [...new Set(releases.flatMap((r) => r.sections.map((s) => surfaceLabel(s.surface))))];

  return (
    <Card
      data-slot="whats-new"
      role="region"
      aria-labelledby="whats-new-title"
      className="anim-rise col-span-6 gap-5 border-border p-5 shadow-none"
    >
      <div className="flex flex-wrap items-center gap-3">
        <Sparkles aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <h2 id="whats-new-title" className="text-base font-medium">
          {t("whats-new.title")} <span className="font-mono">{current}</span>
        </h2>
        {/* Wraps under the title on a phone rather than truncating: the tally
            is the card's whole message while it is collapsed. */}
        <p className="min-w-0 basis-full text-sm text-muted-foreground sm:basis-0 sm:flex-1">
          {t("whats-new.tally", {
            count,
            surfaces: formatList(i18n.language, surfaces.slice(0, 3)),
            from,
          })}
        </p>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onSeen(() => setDismissed(false));
              setDismissed(true);
            }}
          >
            {t("away.seen")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-expanded={open}
            aria-controls="whats-new-notes"
            aria-label={t(open ? "whats-new.collapse" : "whats-new.expand")}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        </div>
      </div>
      {open && (
        <div id="whats-new-notes" className="flex flex-col gap-4">
          <ReleaseNotesList releases={releases} columns />
          <p className="text-xs text-muted-foreground">
            {t("whats-new.only-visible")}{" "}
            <a href={CHANGELOG_URL} target="_blank" rel="noreferrer" className="text-primary hover:underline">
              {t("whats-new.full-changelog")}
            </a>
          </p>
        </div>
      )}
    </Card>
  );
}
