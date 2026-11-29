import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import type { ProviderStatus } from "@/lib/types.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { IncidentBand, incidentProviders } from "./IncidentBand.tsx";

/** Roadmap 4.22: incident mode on the Overview. */

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const incident = { id: "inc1", name: "Elevated 5xx errors on Workers", impact: "major", status: "identified", updatedAt: "2026-08-21T09:41:00Z" };
const down = providerFixture({ id: "cloudflare", name: "Cloudflare", overallStatus: "major_outage", activeIncidents: [incident] });
const degraded = providerFixture({ id: "github", name: "GitHub", overallStatus: "degraded" });
const detail = {
  incident: { providerId: "cloudflare", incidentId: "inc1", name: incident.name, impact: "major", status: "identified", startedAt: "2026-08-21T09:12:00Z", updatedAt: "2026-08-21T09:41:00Z", resolvedAt: null },
  timeline: [
    { at: "2026-08-21T09:12:00Z", label: "opened", status: "investigating" },
    { at: "2026-08-21T09:41:00Z", label: "observed", status: "identified" },
  ],
  actionLog: [],
  polls: [],
  otherActiveIncidents: [],
  notes: [{ id: 1, body: "traffic moved to us-east", createdAt: "2026-08-21T09:59:00Z" }],
};

describe("incidentProviders", () => {
  it("counts a major outage, never a muted one or one in declared maintenance", () => {
    const muted = { ...down, id: "a", mutedUntil: "2099-01-01T00:00:00Z" };
    const planned: ProviderStatus = {
      ...down,
      id: "b",
      maintenance: { active: [{ id: "m", name: "", status: "in_progress", startsAt: "", endsAt: "", componentIds: [] }], upcoming: [] },
    };
    expect(incidentProviders([down, degraded, muted, planned]).map((p) => p.id)).toEqual(["cloudflare"]);
  });
});

describe("IncidentBand", () => {
  it("says nothing while the fleet has no major outage", () => {
    renderWithProviders(<IncidentBand providers={[degraded]} />, { annotations: { annotations: [] } });
    expect(screen.queryByTestId("incident-band")).not.toBeInTheDocument();
  });

  it("puts the incident, its latest updates and who else is hit on top", async () => {
    renderWithProviders(<IncidentBand providers={[down, degraded]} />, { incident: detail, annotations: { annotations: [] } });
    expect(await screen.findByRole("heading", { name: incident.name })).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident-mode.also-hitting", { providers: "GitHub (Degraded)" }))).toBeInTheDocument();
    // Newest first, the operator's own note among them.
    expect(await screen.findByText(i18n.t("incident-mode.note", { body: "traffic moved to us-east" }))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: i18n.t("incident-mode.open") })).toHaveAttribute("href", "#/incidents/cloudflare/inc1");
  });

  it("keeps the band — and the view — up when one of its reads fails", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, errors: { annotations: 500 } });
    expect(await screen.findByRole("heading", { name: incident.name })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("action.retry") })).not.toBeInTheDocument();
  });

  it("adds a note to the incident from the band", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("incident-mode.add-note") }));
    await userEvent.type(screen.getByRole("textbox", { name: i18n.t("incident.notes.add") }), "rolled back");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("incident.notes.add") }));
    const posted = vi
      .mocked(fetch)
      .mock.calls.find(([path, init]) => String(path).includes("/incidents/cloudflare/inc1/notes") && (init as RequestInit | undefined)?.method === "POST");
    expect(posted).toBeDefined();
  });

  it("asks before throwing a typed note away", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("incident-mode.add-note") }));
    await userEvent.type(screen.getByRole("textbox", { name: i18n.t("incident.notes.add") }), "half a thought");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.cancel") }));
    const confirm = await screen.findByRole("dialog", { name: i18n.t("incident-mode.discard.title") });
    // Keeping it gives the draft back untouched.
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.cancel") }));
    expect(await screen.findByRole("textbox", { name: i18n.t("incident.notes.add") })).toHaveValue("half a thought");
  });

  it("goes back to the normal view for this incident only", async () => {
    const { unmount } = renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("incident-mode.dismiss") }));
    expect(screen.queryByTestId("incident-band")).not.toBeInTheDocument();
    unmount();
    // A different incident is a different reason to look.
    const next = { ...down, activeIncidents: [{ ...incident, id: "inc2", name: "DNS failures" }] };
    renderWithProviders(<IncidentBand providers={[next]} />, { incident: detail, annotations: { annotations: [] } });
    expect(await screen.findByRole("heading", { name: "DNS failures" })).toBeInTheDocument();
  });

  it("says how it ended once the outage resolves", async () => {
    const { unmount } = renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await screen.findByTestId("incident-band");
    unmount();
    renderWithProviders(<IncidentBand providers={[{ ...down, overallStatus: "operational", activeIncidents: [] }]} />, {
      annotations: { annotations: [] },
    });
    expect(await screen.findByTestId("incident-resolved")).toHaveTextContent(incident.name);
    expect(screen.getByRole("link", { name: i18n.t("incident-mode.post-mortem") })).toHaveAttribute("href", "#/incidents/cloudflare/inc1");
  });

  it("falls back to the provider page when the outage has no incident of its own", async () => {
    const bare = { ...down, activeIncidents: [] };
    renderWithProviders(<IncidentBand providers={[bare]} />, { annotations: { annotations: [] } });
    expect(await screen.findByRole("heading", { name: i18n.t("incident-mode.no-incident", { provider: "Cloudflare" }) })).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident-mode.kicker", { provider: "Cloudflare" }))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: i18n.t("incident-mode.open") })).toHaveAttribute("href", "#/providers/cloudflare");
  });

  it("links to every other provider that is also down", async () => {
    const other = providerFixture({ id: "aws", name: "AWS", overallStatus: "major_outage", activeIncidents: [{ ...incident, id: "i9", name: "us-east-1 down" }] });
    const quiet = providerFixture({ id: "gcp", name: "GCP", overallStatus: "major_outage" });
    renderWithProviders(<IncidentBand providers={[down, other, quiet]} />, { incident: detail, annotations: { annotations: [] } });
    const withIncident = await screen.findByRole("link", { name: i18n.t("incident-mode.also-open", { provider: "AWS", title: "us-east-1 down" }) });
    expect(withIncident).toHaveAttribute("href", "#/incidents/aws/i9");
    const withoutIncident = screen.getByRole("link", { name: i18n.t("incident-mode.also-open", { provider: "GCP", title: i18n.t("status.major-outage") }) });
    expect(withoutIncident).toHaveAttribute("href", "#/providers/gcp");
  });

  it("shows a loading placeholder while the updates are read", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    expect(screen.getByRole("status", { name: i18n.t("view.loading") })).toHaveAttribute("aria-busy", "true");
    expect(await screen.findByText(i18n.t("incident-mode.note", { body: "traffic moved to us-east" }))).toBeInTheDocument();
  });

  it("says the updates could not be read, and offers a retry", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { errors: { incident: 500 }, annotations: { annotations: [] } });
    expect(await screen.findByText(i18n.t("incident-mode.updates-failed"))).toBeInTheDocument();
    const before = vi.mocked(fetch).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.retry") }));
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(before));
  });

  it("shows three updates and points to the rest, including entries without a status", async () => {
    const long = {
      ...detail,
      timeline: [
        { at: "2026-08-21T09:12:00Z", label: "opened" },
        { at: "2026-08-21T09:20:00Z", label: "observed", status: "investigating" },
        { at: "2026-08-21T09:30:00Z", label: "observed", status: "identified" },
      ],
    };
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: long, annotations: { annotations: [] } });
    const more = await screen.findByRole("link", { name: i18n.t("incident-mode.all-updates", { count: 4 }) });
    expect(more).toHaveAttribute("href", "#/incidents/cloudflare/inc1");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("lists the fleet's recent markers and leaves out old ones and other providers'", async () => {
    const recent = new Date(Date.now() - 3_600_000).toISOString();
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const mk = (id: number, label: string, at: string, providerId: string | null) => ({ id, at, label, colour: "accent", providerId, createdAt: at, createdBy: null });
    renderWithProviders(<IncidentBand providers={[down, degraded]} />, {
      incident: detail,
      annotations: {
        annotations: [
          mk(1, "Deploy API", recent, null),
          mk(2, "Cloudflare tweak", recent, "cloudflare"),
          mk(3, "Unrelated", recent, "stripe"),
          mk(4, "Too old", old, null),
        ],
      },
    });
    expect(await screen.findByText("Deploy API")).toBeInTheDocument();
    expect(screen.getByText("Cloudflare tweak")).toBeInTheDocument();
    expect(screen.queryByText("Unrelated")).not.toBeInTheDocument();
    expect(screen.queryByText("Too old")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: i18n.t("incident-mode.annotations") })).toBeInTheDocument();
  });

  it("closes an empty note draft with Escape and keeps a typed one behind a confirmation it can accept", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("incident-mode.add-note") }));
    await userEvent.type(screen.getByRole("textbox", { name: i18n.t("incident.notes.add") }), "{Escape}");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("incident-mode.add-note") }));
    await userEvent.type(screen.getByRole("textbox", { name: i18n.t("incident.notes.add") }), "draft{Escape}");
    const confirm = await screen.findByRole("dialog", { name: i18n.t("incident-mode.discard.title") });
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("incident-mode.discard.confirm") }));
    await vi.waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: i18n.t("incident-mode.add-note") })).toBeInTheDocument();
  });

  it("says when the note could not be saved", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    const real = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) =>
        init?.method === "POST" ? new Response("{}", { status: 500 }) : real(input, init),
      ),
    );
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("incident-mode.add-note") }));
    await userEvent.type(screen.getByRole("textbox", { name: i18n.t("incident.notes.add") }), "x");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("incident.notes.add") }));
    expect(await screen.findByText(i18n.t("incident-mode.note-failed"))).toBeInTheDocument();
  });

  it("dismisses the resolved strip, and names the provider when the incident had no name", async () => {
    localStorage.setItem(
      "isitdown.incident-mode.last",
      JSON.stringify({ providerId: "cloudflare", providerName: "Cloudflare", incidentId: null, name: "", startedAt: new Date(Date.now() - 600_000).toISOString(), endedAt: new Date().toISOString() }),
    );
    renderWithProviders(<IncidentBand providers={[]} />, { annotations: { annotations: [] } });
    const strip = await screen.findByTestId("incident-resolved");
    expect(strip).toHaveTextContent("Cloudflare");
    expect(screen.queryByRole("link", { name: i18n.t("incident-mode.post-mortem") })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("incident-mode.resolved-dismiss") }));
    expect(screen.queryByTestId("incident-resolved")).not.toBeInTheDocument();
    expect(localStorage.getItem("isitdown.incident-mode.last")).toBeNull();
  });

  it("does not show the resolved strip once ten minutes have passed", () => {
    localStorage.setItem(
      "isitdown.incident-mode.last",
      JSON.stringify({ providerId: "cloudflare", providerName: "Cloudflare", incidentId: "inc1", name: "Old", startedAt: "2020-01-01T00:00:00Z", endedAt: "2020-01-01T01:00:00Z" }),
    );
    renderWithProviders(<IncidentBand providers={[]} />, { annotations: { annotations: [] } });
    expect(screen.queryByTestId("incident-resolved")).not.toBeInTheDocument();
  });

  it("carries on when the browser refuses to store anything", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
      expect(await screen.findByTestId("incident-band")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: i18n.t("incident-mode.dismiss") }));
      expect(screen.queryByTestId("incident-band")).not.toBeInTheDocument();
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("keeps the strip's clock on the incident's own start once the detail arrives", async () => {
    renderWithProviders(<IncidentBand providers={[down]} />, { incident: detail, annotations: { annotations: [] } });
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem("isitdown.incident-mode.last") ?? "{}").startedAt).toBe("2026-08-21T09:12:00Z"));
  });
});
