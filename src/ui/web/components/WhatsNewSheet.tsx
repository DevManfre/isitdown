import { useTranslation } from "react-i18next";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet.tsx";
import { ReleaseNotesList } from "@/components/ReleaseNotesList.tsx";
import { CHANGELOG_URL } from "@/lib/releaseNotes.ts";
import type { BundledReleaseNotes } from "@/lib/types.ts";

/**
 * "What's new", any time — roadmap 10.15. Opened from the rail's version link:
 * the last ten versions the build carries, newest first, readable offline.
 */
export function WhatsNewSheet({
  notes,
  open,
  onOpenChange,
}: {
  notes: BundledReleaseNotes;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-6 overflow-y-auto p-6 sm:max-w-md">
        <SheetHeader className="p-0">
          <SheetTitle className="text-xl">{t("whats-new.sheet-title")}</SheetTitle>
          <SheetDescription>{t("whats-new.sheet-description", { version: notes.currentVersion })}</SheetDescription>
        </SheetHeader>
        {notes.releases.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("whats-new.empty")}</p>
        ) : (
          <ReleaseNotesList releases={notes.releases} currentVersion={notes.currentVersion} />
        )}
        <p className="border-t border-border pt-5 text-sm text-muted-foreground">
          {t("whats-new.sheet-footer", { count: notes.releases.length })}{" "}
          <a href={CHANGELOG_URL} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            {t("whats-new.full-changelog")}
          </a>
        </p>
      </SheetContent>
    </Sheet>
  );
}
