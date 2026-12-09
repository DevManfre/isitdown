import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test/harness.tsx";
import type { FireDrillState, ServiceDefinition } from "@/lib/types.ts";
import { FireDrillRow } from "./FireDrillRow.tsx";
import { FireDrillBanner } from "../FireDrillBanner.tsx";

const service = (id: string, name: string, enabled = true) =>
  ({ id, name, adapter: "statuspage", baseUrl: `https://${id}.example`, enabled, components: [] }) as unknown as ServiceDefinition;

const services = [service("github", "GitHub"), service("slack", "Slack"), service("off", "Off", false)];

const running: FireDrillState = {
  drill: { id: 7, providerId: "github", startedAt: "2026-12-08T10:00:00.000Z", endsAt: "2026-12-08T10:15:00.000Z", endedAt: null },
  reached: [{ channel: "telegram", sent: 2, failed: 0 }],
};

const posts = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body ?? "null")) }));

afterEach(() => vi.unstubAllGlobals());

describe("FireDrillRow", () => {
  it("shows a skeleton, not a start button, while the drill is still loading", () => {
    renderWithProviders(<FireDrillRow services={services} />, { fireDrill: new Promise(() => {}) });
    expect(screen.queryByRole("button", { name: "Start drill…" })).toBeNull();
  });

  it("sends nothing until the confirmation is answered, then starts the chosen drill", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FireDrillRow services={services} />);

    await user.click(await screen.findByRole("button", { name: "Start drill…" }));
    const dialog = await screen.findByRole("dialog", { name: "Start a fire drill for GitHub?" });
    expect(posts()).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Send the drill" }));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.url).toContain("/drills");
    expect(posts()[0]?.body).toEqual({ providerId: "github", minutes: 15 });
  });

  it("cancelling the confirmation sends nothing", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FireDrillRow services={services} />);
    await user.click(await screen.findByRole("button", { name: "Start drill…" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("offers only enabled providers", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FireDrillRow services={services} />);
    await user.click(await screen.findByRole("combobox", { name: "Provider" }));
    expect(screen.getByRole("option", { name: "Slack" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Off" })).toBeNull();
  });

  it("while a drill runs, says who it reached and can end it", async () => {
    const user = userEvent.setup();
    renderWithProviders(<FireDrillRow services={services} />, { fireDrill: running });
    expect(await screen.findByText("Drill running")).toBeTruthy();
    const reached = screen.getByRole("list", { name: "Channels reached" });
    expect(within(reached).getByText("telegram")).toBeTruthy();
    expect(within(reached).getByText("2 sent")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "End now" }));
    await vi.waitFor(() => expect(posts().map((post) => post.url.replace(/^.*(?=\/drills)/, ""))).toEqual(["/drills/7/end"]));
  });

  it("a finished drill that reached nobody says so, and where to look", async () => {
    renderWithProviders(<FireDrillRow services={services} />, {
      fireDrill: { drill: { ...running.drill!, endedAt: "2026-12-08T10:15:00.000Z" }, reached: [] },
    });
    expect(await screen.findByText(/No channel was reached/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start drill…" })).toBeTruthy();
  });

  it("a failed read says so, with a retry", async () => {
    renderWithProviders(<FireDrillRow services={services} />, { errors: { fireDrill: 500 } });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("FireDrillBanner", () => {
  it("says on every view that a running drill's messages are pretend", async () => {
    renderWithProviders(<FireDrillBanner />, { fireDrill: running, config: { services, routing: { rules: [], invalidRules: 0 } } });
    expect(await screen.findByText(/Fire drill on GitHub/)).toBeTruthy();
  });

  it("renders nothing when no drill is running", async () => {
    const { container } = renderWithProviders(<FireDrillBanner />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('[data-slot="fire-drill-banner"]')).toBeNull();
  });
});
