import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { MessagePreviewDialog } from "./MessagePreviewDialog.tsx";

afterEach(() => vi.unstubAllGlobals());

const parts = { heading: "GitHub is degraded", detail: "Two incidents open", url: "https://githubstatus.test" };
const channels = [
  { channel: "telegram", locale: "en", enabled: true, templated: false, text: "GitHub: degraded", parts: null },
  { channel: "slack", locale: "it", enabled: false, templated: true, text: null, parts },
];

const open = async (fixtures: Parameters<typeof renderWithProviders>[1]) => {
  renderWithProviders(<MessagePreviewDialog />, fixtures);
  await userEvent.click(screen.getByRole("button", { name: i18n.t("preview.open") }));
  return screen.findByRole("dialog");
};

describe("MessagePreviewDialog", () => {
  it("shows each channel's rendered text, with its language and the flags that explain it", async () => {
    const dialog = await open({ messagePreview: { kind: "status_change", provider: "GitHub", channels } });
    expect(await within(dialog).findByText("GitHub: degraded")).toBeInTheDocument();
    // The channel that builds a structure of its own shows its parts, not a drawing, and says why.
    expect(within(dialog).getByText(parts.heading)).toBeInTheDocument();
    expect(within(dialog).getByText(parts.detail)).toBeInTheDocument();
    expect(within(dialog).getByText(parts.url)).toBeInTheDocument();
    expect(within(dialog).getByText(i18n.t("preview.structured"))).toBeInTheDocument();
    // Only the second channel is disabled and templated; the first carries neither badge.
    expect(within(dialog).getAllByText(i18n.t("preview.disabled"))).toHaveLength(1);
    expect(within(dialog).getAllByText(i18n.t("preview.templated"))).toHaveLength(1);
    expect(within(dialog).getByText("it")).toBeInTheDocument();
  });

  it("asks for the transition chosen from the menu", async () => {
    const dialog = await open({ messagePreview: { kind: "status_change", provider: "GitHub", channels: [] } });
    await userEvent.click(within(dialog).getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("preview.kind.silent_outage") }));
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("silent_outage"))).toBe(true),
    );
  });
});
