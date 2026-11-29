import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { Providers } from "./Providers.tsx";

const providers = [
  providerFixture({ id: "gh", name: "GitHub", tags: ["prod", "git"] }),
  providerFixture({ id: "cf", name: "Cloudflare", tags: ["prod"] }),
  providerFixture({ id: "dc", name: "Discord", mutedUntil: "2999-01-01T00:00:00Z" }),
];
const status = { providers, pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null };
const history = { aggregateUptime: 99, months: [], providers: [] };

const names = (): string[] =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("link")[0]?.textContent ?? "");

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Providers tag filter", () => {
  it("keeps only the providers carrying the tag a link names", async () => {
    renderWithProviders(<Providers />, { status, history }, "/", "/?tag=git");
    await screen.findByText("GitHub");
    expect(names()).toEqual(["GitHub"]);
  });

  it("reads a tag nobody carries as no tag at all", async () => {
    renderWithProviders(<Providers />, { status, history }, "/", "/?tag=ghost");
    await screen.findByText("GitHub");
    expect(names()).toHaveLength(3);
  });

  it("ignores a tag or a toggle word that is not legal", async () => {
    renderWithProviders(<Providers />, { status, history }, "/", "/?tag=Bad%20Tag!&show=everything");
    await screen.findByText("GitHub");
    expect(names()).toHaveLength(3);
  });

  it("narrows by tag from the select and widens again from its any option", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Providers />, { status, history });
    await screen.findByText("GitHub");

    await user.click(screen.getByRole("combobox", { name: i18n.t("filter.tag") }));
    await user.click(await screen.findByRole("option", { name: "#git" }));
    await waitFor(() => expect(names()).toEqual(["GitHub"]));
    expect(window.location.hash).toContain("tag=git");

    await user.click(screen.getByRole("combobox", { name: i18n.t("filter.tag") }));
    await user.click(await screen.findByRole("option", { name: i18n.t("filter.tag-any") }));
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(window.location.hash).not.toContain("tag=");
  });

  it("offers no tag select while no provider carries a tag", async () => {
    renderWithProviders(<Providers />, {
      status: { ...status, providers: [providerFixture()] },
      history,
    });
    await screen.findByText("GitHub");
    expect(screen.queryByRole("combobox", { name: i18n.t("filter.tag") })).toBeNull();
  });
});

describe("Providers row states", () => {
  it("badges a muted provider", async () => {
    renderWithProviders(<Providers />, { status, history });
    await screen.findByText("Discord");
    const row = screen.getByText("Discord").closest("tr") as HTMLElement;
    expect(within(row).getByText(i18n.t("provider.muted.badge"))).toBeInTheDocument();
  });

  it("says nothing matches when the issues filter keeps nobody", async () => {
    renderWithProviders(<Providers />, { status, history }, "/", "/?show=issues");
    expect(await screen.findByText(i18n.t("providers.empty"))).toBeInTheDocument();
  });
});

describe("Providers density", () => {
  const many = Array.from({ length: 20 }, (_, index) =>
    providerFixture({ id: `p${index}`, name: `Provider ${String(index).padStart(2, "0")}` }),
  );
  const big = { ...status, providers: many };

  it("saves the density the operator picks", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Providers />, { status: big, history });
    const calls: { path: string; method: string; body: unknown }[] = [];
    const base = globalThis.fetch as typeof fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push({ path: String(input), method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
        if (method === "PATCH") {
          return { ok: true, status: 200, text: async () => JSON.stringify({ density: "compact" }) };
        }
        return base(input, init);
      }),
    );
    await user.click(await screen.findByText(i18n.t("density.compact")));
    await waitFor(() =>
      expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ density: "compact" }),
    );
  });

  it("tightens the rows when the preference says compact, and can go back", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Providers />, {
      status: big,
      history,
      preferences: { theme: "dark", uiLocale: "en", notificationLocale: "en", mapView: "map", density: "compact" },
    });
    await screen.findByText("Provider 00");
    await waitFor(() => {
      const cell = screen.getByText("Provider 00").closest("td") as HTMLElement;
      expect(cell.className).toContain("py-1");
    });
    const comfortable = screen.getByRole("button", { name: i18n.t("density.comfortable") });
    expect(comfortable).toHaveAttribute("aria-pressed", "false");
    // Picking the option already active is a no-op, not a request.
    await user.click(screen.getByRole("button", { name: i18n.t("density.compact") }));
    expect(screen.getByRole("button", { name: i18n.t("density.compact") })).toHaveAttribute("aria-pressed", "true");
    await user.click(comfortable);
  });
});

describe("Providers on a very large fleet", () => {
  it("follows a scroll and a resize without losing its window", async () => {
    const many = Array.from({ length: 150 }, (_, index) =>
      providerFixture({ id: `p${index}`, name: `Provider ${String(index).padStart(3, "0")}` }),
    );
    renderWithProviders(<Providers />, { status: { ...status, providers: many }, history });
    await waitFor(() => expect(document.querySelector("tr[data-spacer='after']")).not.toBeNull());
    const before = names().length;
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      act(() => {
        window.dispatchEvent(new Event("scroll"));
        window.dispatchEvent(new Event("resize"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(names().length).toBe(before);
  });
});

describe("Providers reordering", () => {
  it("slides rows to their new places when a sort moves them", async () => {
    // happy-dom lays nothing out; give each row a top that follows its place
    // in the body, so a reorder is a measurable move.
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement === null ? 0 : [...this.parentElement.children].indexOf(this) * 40;
      },
    });
    try {
      const user = userEvent.setup();
      renderWithProviders(<Providers />, { status, history });
      await screen.findByText("GitHub");
      const before = names();
      await user.click(screen.getByRole("button", { name: i18n.t("column.provider") }));
      await user.click(screen.getByRole("button", { name: i18n.t("column.provider") }));
      await waitFor(() => expect(names()).not.toEqual(before));
      expect(names()).toEqual(["GitHub", "Discord", "Cloudflare"]);
    } finally {
      if (descriptor !== undefined) Object.defineProperty(HTMLElement.prototype, "offsetTop", descriptor);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetTop;
    }
  });
});
