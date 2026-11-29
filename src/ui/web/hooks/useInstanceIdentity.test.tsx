import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/harness.tsx";
import { useAccent, useInstanceIdentity } from "./useInstanceIdentity.ts";

const prefs = (over: Record<string, unknown>) => ({
  theme: "dark",
  uiLocale: "en",
  notificationLocale: "en",
  mapView: "off",
  density: "comfortable",
  ...over,
});

function Identity() {
  const identity = useInstanceIdentity();
  return (
    <p data-testid="identity" data-custom={String(identity.custom)} data-logo={identity.logoUrl ?? "none"}>
      {identity.name}
    </p>
  );
}

function Accent() {
  useAccent();
  return null;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute("data-variant");
  localStorage.clear();
});

describe("useInstanceIdentity", () => {
  it("wears the product's own name and mark until the operator sets one", async () => {
    const view = renderWithProviders(<Identity />, { preferences: prefs({}) });
    await waitFor(() => expect(view.getByTestId("identity")).toHaveAttribute("data-custom", "false"));
    expect(view.getByTestId("identity")).toHaveAttribute("data-logo", "none");
    expect(view.getByTestId("identity")).toHaveTextContent("IsItDown");
  });

  it("wears the operator's name and logo, trimmed, and treats a blank name as none", async () => {
    const view = renderWithProviders(<Identity />, {
      preferences: prefs({ instanceName: "  Acme Ops  ", logoUrl: "https://acme.test/logo.svg" }),
    });
    await waitFor(() => expect(view.getByTestId("identity")).toHaveTextContent("Acme Ops"));
    expect(view.getByTestId("identity")).toHaveAttribute("data-custom", "true");
    expect(view.getByTestId("identity")).toHaveAttribute("data-logo", "https://acme.test/logo.svg");
  });

  it("reads an empty logo address as no logo", async () => {
    const view = renderWithProviders(<Identity />, { preferences: prefs({ instanceName: "   ", logoUrl: "" }) });
    await waitFor(() => expect(view.getByTestId("identity")).toHaveAttribute("data-logo", "none"));
    expect(view.getByTestId("identity")).toHaveAttribute("data-custom", "false");
  });
});

describe("useAccent", () => {
  it("paints the operator's accent on the document once preferences answer", async () => {
    renderWithProviders(<Accent />, { preferences: prefs({ accentColor: "#" + "336699" }) });
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--color-accent")).not.toBe(""));
  });

  it("leaves the document alone while the read has not answered", async () => {
    renderWithProviders(<Accent />, { preferences: prefs({}) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.documentElement.getAttribute("style") ?? "").toBe("");
  });

  it("keeps the high-contrast theme's own accent, remembering the choice without wearing it", async () => {
    localStorage.setItem("isitdown.theme", "contrast");
    renderWithProviders(<Accent />, { preferences: prefs({ accentColor: "#" + "336699" }) });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.documentElement.style.getPropertyValue("--color-accent")).toBe("");
    await waitFor(() => expect(localStorage.getItem("isitdown.identity")).not.toBeNull());
  });
});
