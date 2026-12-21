import { Action, ActionPanel, Icon, Keyboard, List, openExtensionPreferences } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { ICON, LABEL, baseUrl, fetchStatus, providerLink, severity, worst } from "./shared";

export default function Command() {
  const { data, error, isLoading, revalidate } = useCachedPromise(fetchStatus, [], { keepPreviousData: true });
  const providers = (data?.providers ?? [])
    .filter((p) => p.enabled)
    .sort((a, b) => severity(a.overallStatus) - severity(b.overallStatus) || a.name.localeCompare(b.name));

  if (error && !data) {
    return (
      <List>
        <List.EmptyView
          icon={Icon.WifiDisabled}
          title="Cannot read IsItDown"
          description={error.message}
          actions={
            <ActionPanel>
              <Action title="Retry" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      </List>
    );
  }

  return (
    <List isLoading={isLoading} searchBarPlaceholder="Filter providers">
      <List.Section title={data ? `Worst: ${LABEL[worst(data.providers)]}` : undefined}>
        {providers.map((p) => (
          <List.Item
            key={p.id}
            title={p.name}
            icon={{ ...ICON[p.overallStatus], tooltip: LABEL[p.overallStatus] }}
            keywords={[p.id, LABEL[p.overallStatus]]}
            accessories={[{ text: LABEL[p.overallStatus] }]}
            actions={
              <ActionPanel>
                <Action.OpenInBrowser title="Open in Dashboard" url={providerLink(p.id)} />
                <Action.CopyToClipboard title="Copy Dashboard URL" content={providerLink(p.id)} />
                <Action.OpenInBrowser title="Open Overview" url={baseUrl()} shortcut={Keyboard.Shortcut.Common.Open} />
                <Action
                  title="Refresh"
                  icon={Icon.ArrowClockwise}
                  onAction={revalidate}
                  shortcut={Keyboard.Shortcut.Common.Refresh}
                />
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
      {data && providers.length === 0 && (
        <List.EmptyView icon={Icon.Tray} title="No providers yet" description="Add one in the IsItDown dashboard." />
      )}
    </List>
  );
}
