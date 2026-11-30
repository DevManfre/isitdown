import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { DownloadMenu } from "./DownloadMenu.tsx";

describe("DownloadMenu", () => {
  it("offers files as links and in-browser exports as actions, one section per promise", async () => {
    const onSelect = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <DownloadMenu
          groups={[
            {
              items: [
                { format: "CSV", href: "/export.csv", description: "Download CSV" },
                { format: "JSON", onSelect, description: "Build JSON here" },
              ],
            },
            { label: "Subscribe", items: [{ format: "RSS", href: "/feed.xml", description: "Subscribe by RSS" }] },
          ]}
        />
      </I18nextProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.download") }));
    expect(await screen.findByRole("menuitem", { name: "Download CSV" })).toHaveAttribute("href", "/export.csv");
    expect(screen.getByText("Subscribe")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Subscribe by RSS" })).toHaveAttribute("href", "/feed.xml");
    await userEvent.click(screen.getByRole("menuitem", { name: "Build JSON here" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("takes a label of its own for the trigger", () => {
    render(
      <I18nextProvider i18n={i18n}>
        <DownloadMenu label="Take away" groups={[{ items: [] }]} />
      </I18nextProvider>,
    );
    expect(screen.getByRole("button", { name: "Take away" })).toBeInTheDocument();
  });
});
