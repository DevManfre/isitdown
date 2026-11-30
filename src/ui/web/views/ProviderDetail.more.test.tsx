import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { ProviderDetail } from "./ProviderDetail.tsx";

const noIncidents = {
  active: [],
  page: { items: [], page: 1, pageSize: 10, total: 0 },
  counts: { all: 0, active: 0, resolved: 0 },
};

const mount = (over: Parameters<typeof providerFixture>[0] = {}) =>
  renderWithProviders(
    <ProviderDetail />,
    {
      status: { providers: [providerFixture(over)], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null },
      incidents: noIncidents,
    },
    "/providers/:providerId",
    "/providers/github",
  );

afterEach(() => vi.unstubAllGlobals());

describe("ProviderDetail extras", () => {
  it("lists the provider's tags and its runbook, above the history", async () => {
    mount({ tags: ["prod", "git"], runbook: "Page the **on-call** first" });
    const tags = await screen.findByRole("list", { name: i18n.t("field.tags") });
    expect(within(tags).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["#prod", "#git"]);
    const runbook = screen.getByTestId("provider-runbook");
    expect(runbook).toHaveTextContent("Page the on-call first");
    expect(within(runbook).getByRole("heading", { name: i18n.t("field.runbook") })).toBeInTheDocument();
  });

  it("shows only the line the operator filled in, not both", async () => {
    mount({ owner: "@alice" });
    const context = await screen.findByTestId("provider-context");
    expect(context).toHaveTextContent("@alice");
    expect(context).not.toHaveTextContent(i18n.t("field.impact"));
  });

  it("badges a muted provider and says its incident list is empty", async () => {
    mount({ mutedUntil: "2999-01-01T00:00:00Z" });
    expect(await screen.findByText(i18n.t("provider.muted"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incidents.empty-list"))).toBeInTheDocument();
  });

  it("explains a suspicion that carries no note", async () => {
    mount({
      overallStatus: "operational",
      suspected: { status: "major_outage", probeId: "github-api", since: "2026-10-06T20:06:00Z" },
    });
    const probe = await screen.findByRole("link", { name: "github-api" });
    expect(probe.closest("p")).not.toHaveTextContent("(");
  });

  it("reads a route with no provider id as a provider nothing knows", async () => {
    renderWithProviders(
      <ProviderDetail />,
      { status: { providers: [providerFixture()], pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null } },
      "/",
    );
    expect(await screen.findByText(/No provider called\s+is being watched/)).toBeInTheDocument();
  });
});
