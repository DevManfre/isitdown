import { Icon, MenuBarExtra, open } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { ICON, LABEL, baseUrl, fetchStatus, providerLink, severity, worst } from "./shared";

export default function Command() {
  const { data, error, isLoading } = useCachedPromise(fetchStatus, [], { keepPreviousData: true });
  const live = (data?.providers ?? []).filter((p) => p.enabled);
  const troubled = live
    .filter((p) => p.overallStatus !== "operational")
    .sort((a, b) => severity(a.overallStatus) - severity(b.overallStatus) || a.name.localeCompare(b.name));
  const overall = data ? worst(data.providers) : "unknown";

  return (
    <MenuBarExtra
      isLoading={isLoading}
      icon={error && !data ? Icon.WifiDisabled : ICON[overall]}
      tooltip={error && !data ? error.message : `IsItDown: ${LABEL[overall]}`}
      title={troubled.length > 0 ? String(troubled.length) : undefined}
    >
      {error && !data ? (
        <MenuBarExtra.Item title={error.message} />
      ) : (
        <>
          <MenuBarExtra.Item
            title={troubled.length === 0 ? "All providers operational" : `${LABEL[overall]} (worst)`}
          />
          <MenuBarExtra.Section>
            {troubled.map((p) => (
              <MenuBarExtra.Item
                key={p.id}
                title={`${p.name}: ${LABEL[p.overallStatus]}`}
                icon={ICON[p.overallStatus]}
                onAction={() => open(providerLink(p.id))}
              />
            ))}
          </MenuBarExtra.Section>
        </>
      )}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item title="Open Dashboard" onAction={() => open(baseUrl())} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
