import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { SHORTCUTS_EVENT, ShortcutsDialog } from "./ShortcutsDialog.tsx";

afterEach(() => vi.restoreAllMocks());

const open = async () => {
  renderWithProviders(<ShortcutsDialog />, {});
  act(() => {
    window.dispatchEvent(new Event(SHORTCUTS_EVENT));
  });
  return screen.findByRole("dialog", { name: i18n.t("shortcuts.title") });
};

describe("ShortcutsDialog", () => {
  it("names the palette chord for the platform it runs on: Ctrl K by default", async () => {
    const dialog = await open();
    expect(dialog).toHaveTextContent("Ctrl K");
  });

  it("names the command key on a Mac", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const dialog = await open();
    expect(dialog).toHaveTextContent("⌘ K");
    expect(dialog).not.toHaveTextContent("Ctrl K");
  });
});
