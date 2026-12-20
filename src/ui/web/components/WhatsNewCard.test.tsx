import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { BundledReleaseNotes } from "@/lib/types.ts";
import { WhatsNewCard } from "./WhatsNewCard.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

const notes: BundledReleaseNotes = {
  currentVersion: "2.68.0",
  releases: [
    {
      version: "2.68.0",
      date: "2026-12-19",
      sections: [{ surface: "UI", items: [{ emoji: "✨", text: "Seed providers on first boot" }] }],
    },
    {
      version: "2.67.0",
      date: "2026-12-18",
      sections: [{ surface: "NOTIFIERS", items: [{ emoji: "✨", text: "Write outages on Grafana" }] }],
    },
    { version: "2.66.0", date: "2026-12-17", sections: [{ surface: "FEEDS", items: [{ emoji: "🐛", text: "Old news" }] }] },
  ],
};

const prefs = (seenVersion: string | null | undefined) => ({
  theme: "system",
  uiLocale: "en",
  notificationLocale: "en",
  ...(seenVersion === undefined ? {} : { seenVersion }),
});

/** Every PATCH the card sent to the preferences, as the body it carried. */
const patches = () =>
  (fetch as unknown as { mock: { calls: [string, RequestInit | undefined][] } }).mock.calls
    .filter(([path, init]) => String(path).startsWith("/api/preferences") && init?.method === "PATCH")
    .map(([, init]) => JSON.parse(String(init?.body)) as { seenVersion?: string });

/** Both reads answered and rendered: a card that was going to show has shown. */
async function settled(): Promise<void> {
  await waitFor(() => {
    const paths = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([path]) => String(path));
    expect(paths.some((p) => p.startsWith("/config/release-notes"))).toBe(true);
    expect(paths.some((p) => p.startsWith("/api/preferences"))).toBe(true);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
}

const region = () => screen.queryByRole("region", { name: new RegExp(i18n.t("whats-new.title")) });

describe("WhatsNewCard", () => {
  it("after an update, tells what every version since the last one seen brought", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.66.0"), releaseNotes: notes });
    expect(await screen.findByRole("region", { name: /2\.68\.0/ })).toBeInTheDocument();
    // Literal on purpose: built from the catalog, a placeholder the
    // interpolation never filled would match itself.
    expect(screen.getByText("2 changes · UI and Notifiers · updated from 2.66.0")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("whats-new.expand") }));
    expect(screen.getByText("Seed providers on first boot")).toBeInTheDocument();
    expect(screen.getByText("Write outages on Grafana")).toBeInTheDocument();
    // Seen before this update: not this update's news.
    expect(screen.queryByText("Old news")).toBeNull();
  });

  it("closes for good once seen, storing the running version for the instance", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.67.0"), releaseNotes: notes });
    await user.click(await screen.findByRole("button", { name: i18n.t("away.seen") }));
    expect(region()).toBeNull();
    expect(patches()).toEqual([{ seenVersion: "2.68.0" }]);
  });

  it("stays away once the running version has been seen", async () => {
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.68.0"), releaseNotes: notes });
    await settled();
    expect(region()).toBeNull();
    expect(patches()).toEqual([]);
  });

  it("comes back when a newer version arrives", async () => {
    const newer: BundledReleaseNotes = {
      currentVersion: "2.69.0",
      releases: [
        { version: "2.69.0", date: null, sections: [{ surface: "POLLER", items: [{ emoji: "⚡", text: "Faster" }] }] },
        ...notes.releases,
      ],
    };
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.68.0"), releaseNotes: newer });
    expect(await screen.findByRole("region", { name: /2\.69\.0/ })).toBeInTheDocument();
  });

  it("on a fresh install shows nothing and quietly records the running version", async () => {
    renderWithProviders(<WhatsNewCard />, { preferences: prefs(null), releaseNotes: notes });
    await waitFor(() => expect(patches()).toEqual([{ seenVersion: "2.68.0" }]));
    expect(region()).toBeNull();
  });

  it("an update with nothing to notice moves the seen version on without a card", async () => {
    const quiet: BundledReleaseNotes = {
      currentVersion: "2.68.1",
      releases: [{ version: "2.68.1", date: null, sections: [] }, ...notes.releases],
    };
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.68.0"), releaseNotes: quiet });
    await waitFor(() => expect(patches()).toEqual([{ seenVersion: "2.68.1" }]));
    expect(region()).toBeNull();
  });

  it("says nothing to a server from before the feature", async () => {
    renderWithProviders(<WhatsNewCard />, { preferences: prefs(undefined), releaseNotes: notes });
    await settled();
    expect(region()).toBeNull();
    expect(patches()).toEqual([]);
  });
});

describe("WhatsNewCard when the instance cannot store it", () => {
  it("comes back if saying it was seen fails, rather than reappearing silently next visit", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WhatsNewCard />, { preferences: prefs("2.67.0"), releaseNotes: notes });
    const seen = await screen.findByRole("button", { name: i18n.t("away.seen") });
    const ok = fetch as unknown as (input: string, init?: RequestInit) => Promise<unknown>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) =>
        init?.method === "PATCH" ? { ok: false, status: 500, text: async () => '{"error":{"message":"disk full"}}' } : ok(input, init),
      ),
    );
    await user.click(seen);
    expect(await screen.findByRole("region", { name: /2\.68\.0/ })).toBeInTheDocument();
  });
});
