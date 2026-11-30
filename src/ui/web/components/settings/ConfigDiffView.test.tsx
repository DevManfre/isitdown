import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { ConfigDiff } from "@/lib/types.ts";
import { ConfigDiffView, shortValue } from "./ConfigDiffView.tsx";

const none: ConfigDiff = {
  services: { added: [], removed: [], changed: [] },
  settings: [],
  channels: [],
  routing: null,
  recipients: null,
  empty: false,
};

describe("shortValue", () => {
  it.each([
    [null, "—"],
    [undefined, "—"],
    ["plain", "plain"],
    [42, "42"],
    [{ a: 1 }, '{"a":1}'],
    [false, "false"],
  ])("renders %j as %j", (value, expected) => {
    expect(shortValue(value)).toBe(expected);
  });

  it("cuts a long value to 80 characters with an ellipsis, and leaves an 80-character one alone", () => {
    expect(shortValue("x".repeat(80))).toBe("x".repeat(80));
    const cut = shortValue("y".repeat(81));
    expect(cut).toBe(`${"y".repeat(77)}…`);
    expect(cut).toHaveLength(78);
  });
});

describe("ConfigDiffView", () => {
  it("says in words that nothing would change", () => {
    renderWithProviders(<ConfigDiffView diff={{ ...none, empty: true }} />);
    expect(screen.getByText(i18n.t("config.diff.empty"))).toBeTruthy();
    expect(screen.queryByTestId("config-diff")).toBeNull();
  });

  it("groups providers added, removed and changed, and each changed value as from-to", () => {
    renderWithProviders(
      <ConfigDiffView
        diff={{
          ...none,
          services: {
            added: ["acme"],
            removed: ["old"],
            changed: [{ id: "github", changes: [{ path: "interval", from: 5, to: null }] }],
          },
        }}
      />,
    );
    const view = screen.getByTestId("config-diff");
    const section = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
    expect(section(i18n.t("config.diff.services-added")).getByText("acme")).toBeTruthy();
    expect(section(i18n.t("config.diff.services-removed")).getByText("old")).toBeTruthy();
    const changed = section(i18n.t("config.diff.services-changed"));
    expect(changed.getByText("github")).toBeTruthy();
    expect(changed.getByText(i18n.t("config.diff.change", { path: "interval", from: "5", to: "—" }))).toBeTruthy();
    // Groups with nothing in them are not drawn at all.
    expect(within(view).queryByRole("heading", { name: i18n.t("config.diff.settings") })).toBeNull();
    expect(within(view).queryByRole("heading", { name: i18n.t("config.diff.channels") })).toBeNull();
  });

  it("lists settings and channel changes, and the routing and recipient counts", () => {
    renderWithProviders(
      <ConfigDiffView
        diff={{
          ...none,
          settings: [{ path: "retention.days", from: 90, to: 120 }],
          channels: [{ id: "telegram", changes: [{ path: "enabled", from: true, to: false }] }],
          routing: { from: 1, to: 3 },
          recipients: { from: 0, to: 2 },
        }}
      />,
    );
    expect(screen.getByText(i18n.t("config.diff.change", { path: "retention.days", from: "90", to: "120" }))).toBeTruthy();
    expect(screen.getByText("telegram")).toBeTruthy();
    expect(screen.getByText(i18n.t("config.diff.change", { path: "enabled", from: "true", to: "false" }))).toBeTruthy();
    expect(screen.getByText(i18n.t("config.diff.routing", { from: 1, to: 3 }))).toBeTruthy();
    expect(screen.getByText(i18n.t("config.diff.recipients", { from: 0, to: 2 }))).toBeTruthy();
  });

  it("shows only the recipients line when routing did not move", () => {
    renderWithProviders(<ConfigDiffView diff={{ ...none, recipients: { from: 1, to: 1 } }} />);
    expect(screen.getByText(i18n.t("config.diff.recipients", { from: 1, to: 1 }))).toBeTruthy();
    expect(screen.queryByText(/routing/i)).toBeNull();
  });
});
