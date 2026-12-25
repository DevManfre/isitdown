import { useTranslation } from "react-i18next";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { ReleaseHeading, ReleaseNoteSections } from "@/components/ReleaseNotesList.tsx";
import { UpdateCommand } from "@/components/settings/UpdateCommand.tsx";
import { useUpdateNotes } from "@/hooks/queries.ts";
import { UPGRADE_DOCS_URL } from "@/lib/releaseNotes.ts";
import type { InstallMethod } from "@/lib/types.ts";

const GITHUB_RELEASE = (version: string) => `https://github.com/DevManfre/isitdown/releases/tag/v${version}`;

/**
 * The update command (roadmap 10.14) and the newer version's notes (roadmap
 * 10.15) under the update badge. The command needs no network, so it is there
 * while the notes load and when they cannot be read. Mounted only while the
 * badge is open, so GitHub is asked only when the operator wants to read them.
 * GitHub not answering leaves the link alone.
 */
export function UpdateNotes({
  id,
  version,
  installMethod,
}: {
  id: string;
  version: string;
  installMethod: InstallMethod | undefined;
}) {
  const { t } = useTranslation();
  const { data, isPending } = useUpdateNotes(true);
  const url = data?.url ?? GITHUB_RELEASE(version);
  const links = (
    <div className="flex flex-wrap gap-4 text-sm">
      <a href={url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
        {t("whats-new.open-release")}
      </a>
      <a href={UPGRADE_DOCS_URL} target="_blank" rel="noreferrer" className="text-primary hover:underline">
        {t("whats-new.how-to-update")}
      </a>
    </div>
  );

  return (
    <div id={id} className="flex max-w-3xl flex-col gap-6 p-4">
      <UpdateCommand version={version} installMethod={installMethod} />
      <div className="flex flex-col gap-3" aria-busy={isPending} aria-live="polite">
        {isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : data?.sections == null ? (
          <p className="text-sm text-muted-foreground">{t("whats-new.update-unavailable")}</p>
        ) : (
          <>
            <ReleaseHeading release={{ version: data.version, date: data.date, sections: data.sections }} />
            {data.sections.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("whats-new.nothing-visible")}</p>
            ) : (
              <ReleaseNoteSections sections={data.sections} />
            )}
            <p className="text-xs text-muted-foreground">{t("whats-new.from-github")}</p>
          </>
        )}
        {links}
      </div>
    </div>
  );
}
