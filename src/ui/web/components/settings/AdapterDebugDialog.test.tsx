import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { AdapterDebugDialog } from "./AdapterDebugDialog.tsx";
import type { ServiceDefinition } from "@/lib/types.ts";

const service: ServiceDefinition = {
  id: "acme",
  name: "Acme",
  adapter: "html",
  baseUrl: "https://status.acme.test",
  enabled: true,
  components: [],
  scopeToComponents: false,
  options: { selector: ".status-banner" },
};

/** What `GET /debug/adapters` answers: one provider, one failed read. */
const adapterDebug = {
  providers: [
    {
      id: "acme",
      name: "Acme",
      adapter: "html",
      baseUrl: "https://status.acme.test",
      enabled: true,
      options: { selector: ".status-banner" },
      probes: [
        {
          at: "2026-09-08T12:00:00.000Z",
          ok: false,
          attempts: 3,
          durationMs: 812,
          error: "html fetch for acme failed: HTTP 503",
        },
        { at: "2026-09-08T11:57:00.000Z", ok: true, attempts: 1, durationMs: 96, notModified: true },
      ],
    },
  ],
};

afterEach(() => vi.unstubAllGlobals());

/** Opens the dialog, which is where every assertion below lives. */
async function open(fixtures: Parameters<typeof renderWithProviders>[1] = {}): Promise<HTMLElement> {
  renderWithProviders(<AdapterDebugDialog service={service} />, fixtures);
  await userEvent.click(screen.getByRole("button", { name: i18n.t("action.debug-adapter") }));
  return await screen.findByRole("dialog");
}

describe("AdapterDebugDialog", () => {
  it("shows the adapter, its options and the recent reads", async () => {
    const dialog = await open({ adapterDebug });

    expect(within(dialog).getByText(/html · https:\/\/status\.acme\.test/)).toBeTruthy();
    expect(within(dialog).getByText(/selector=\.status-banner/)).toBeTruthy();
    // The error in full: it is what the container logs were being read for.
    expect(await within(dialog).findByText(/HTTP 503/)).toBeTruthy();
    // And the 304, so "answered instantly" and "we never asked" stay apart.
    expect(within(dialog).getByText(i18n.t("adapter.debug.not-modified"))).toBeTruthy();
  });

  it("shows why a read that succeeded still did not say operational", async () => {
    // A probe's own account of itself: the read worked, the answer was the
    // problem, and the severity alone cannot say which answer (roadmap 1.8).
    const dialog = await open({
      adapterDebug: {
        providers: [
          {
            ...adapterDebug.providers[0],
            adapter: "http",
            probes: [
              {
                at: "2026-09-08T12:00:00.000Z",
                ok: true,
                attempts: 1,
                durationMs: 40,
                note: "answered HTTP 503, outside the accepted 200-299",
              },
            ],
          },
        ],
      },
    });

    expect(await within(dialog).findByText(/answered HTTP 503, outside the accepted 200-299/)).toBeTruthy();
  });

  it("says so plainly when nothing has been polled yet", async () => {
    const dialog = await open({ adapterDebug: { providers: [] } });
    expect(await within(dialog).findByText(i18n.t("adapter.debug.empty"))).toBeTruthy();
  });

  it("reads the page on demand and reports what the adapter made of it", async () => {
    const dialog = await open({ adapterDebug });

    const base = globalThis.fetch as typeof fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input) === "/debug/adapters/acme/probe") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                ok: true,
                durationMs: 120,
                status: {
                  overallStatus: "degraded",
                  activeIncidents: [],
                  components: [],
                  maintenances: [],
                  fetchedAt: "2026-09-08T12:01:00.000Z",
                },
              }),
          };
        }
        return base(input, init);
      }),
    );

    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("adapter.debug.probe") }));

    const result = await screen.findByTestId("adapter-probe-result");
    await waitFor(() => expect(result.textContent).toContain(i18n.t("status.degraded")));
  });

  it("calls out a read that parsed into nothing, which is what a stale selector looks like", async () => {
    const dialog = await open({ adapterDebug });

    const base = globalThis.fetch as typeof fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input) === "/debug/adapters/acme/probe") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                ok: true,
                durationMs: 120,
                status: {
                  overallStatus: "unknown",
                  activeIncidents: [],
                  components: [],
                  maintenances: [],
                  fetchedAt: "2026-09-08T12:01:00.000Z",
                },
              }),
          };
        }
        return base(input, init);
      }),
    );

    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("adapter.debug.probe") }));

    expect(await screen.findByText(i18n.t("adapter.debug.unknown-warning"))).toBeTruthy();
  });

  // Roadmap 5.13: the diagnose dialog is reachable and escapable by keyboard,
  // shown rather than assumed from "it is a Radix dialog".
  it("takes focus, keeps Tab inside, and hands focus back on Escape", async () => {
    renderWithProviders(<AdapterDebugDialog service={service} />, { adapterDebug });
    const trigger = screen.getByRole("button", { name: i18n.t("action.debug-adapter") });
    await userEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");

    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 6; i += 1) await userEvent.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

// Roadmap 5.11: the chain from what was read to what you were told.
describe("AdapterDebugDialog — why this status", () => {
  const explanation = {
    id: "acme",
    reading: { fetchedAt: "2026-09-08T12:00:00.000Z", overallStatus: "partial_outage", activeIncidents: 1 },
    components: [
      { id: "api", name: "API", status: "partial_outage" },
      { id: "web", name: "Web", status: "operational" },
    ],
    rule: "scoped",
    told: "operational",
    damping: { confirmSamples: 3, count: 2, held: true },
  };

  /** The five steps, in the order a reader follows them. */
  const steps = (dialog: HTMLElement) =>
    within(within(dialog).getByRole("list", { name: i18n.t("adapter.explain.title") }))
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");

  it("walks reading, components, rule, what you were told and the damping, in that order", async () => {
    const dialog = await open({ adapterDebug, adapterExplain: explanation });
    await within(dialog).findByText(/2 of 3/);

    const [reading, components, rule, told, damping] = steps(dialog);
    expect(reading).toContain(i18n.t("status.partial-outage"));
    expect(reading).toContain("1");
    expect(components).toContain("API");
    expect(components).toContain(i18n.t("status.partial-outage"));
    expect(components).not.toContain("Web");
    expect(rule).toContain(i18n.t("adapter.explain.rule-scoped"));
    expect(told).toContain(i18n.t("status.operational"));
    expect(damping).toContain("2 of 3");
  });

  it("says nothing is being held while damping is on but idle", async () => {
    const dialog = await open({
      adapterDebug,
      adapterExplain: { ...explanation, damping: { confirmSamples: 3, count: 0, held: false } },
    });
    expect(await within(dialog).findByText(i18n.t("adapter.explain.damping-idle", { required: 3 }))).toBeTruthy();
  });

  it("says damping is off when one sample is enough, rather than showing a count out of one", async () => {
    const dialog = await open({
      adapterDebug,
      adapterExplain: { ...explanation, damping: { confirmSamples: 1, count: 0, held: false } },
    });
    expect(await within(dialog).findByText(i18n.t("adapter.explain.damping-off"))).toBeTruthy();
    expect(within(dialog).queryByText(/of 1/)).toBeNull();
  });

  it("does not invent a reading for a provider nothing has read yet", async () => {
    const dialog = await open({ adapterDebug });
    expect(await within(dialog).findByText(i18n.t("adapter.explain.reading-none"))).toBeTruthy();
    expect(within(dialog).getByText(i18n.t("adapter.explain.told-none"))).toBeTruthy();
  });

  describe("why the provider shows the status it shows", () => {
    const explain = (over: Record<string, unknown>) => ({
      id: "acme",
      reading: { fetchedAt: "2026-09-08T12:00:00.000Z", overallStatus: "operational", activeIncidents: 0 },
      components: [{ id: "a", name: "API", status: "operational" }],
      rule: "overall",
      told: "operational",
      damping: { confirmSamples: 1, count: 0, held: false },
      ...over,
    });

    it("says every component is fine, the provider's own figure decides, and damping is off", async () => {
      const dialog = await open({ adapterDebug, adapterExplain: explain({}) });
      const chain = await within(dialog).findByRole("list", { name: i18n.t("adapter.explain.title") });
      expect(within(chain).getByText(i18n.t("adapter.explain.components-ok", { count: 1 }))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.rule-overall"))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.told", { status: i18n.t("status.operational") }))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.damping-off"))).toBeTruthy();
    });

    it("lists the components that are not operational, says the selection decides, and that damping is holding a change", async () => {
      const dialog = await open({
        adapterDebug,
        adapterExplain: explain({
          components: [
            { id: "a", name: "API", status: "major_outage" },
            { id: "b", name: "Web", status: "operational" },
          ],
          rule: "scoped",
          damping: { confirmSamples: 3, count: 1, held: true },
        }),
      });
      const chain = await within(dialog).findByRole("list", { name: i18n.t("adapter.explain.title") });
      expect(
        within(chain).getByText(
          i18n.t("adapter.explain.components-bad", { count: 1, total: 2, list: `API (${i18n.t("status.major-outage")})` }),
        ),
      ).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.rule-scoped"))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.damping-held", { count: 1, required: 3 }))).toBeTruthy();
    });

    it("says nothing has been read, no components, nobody told yet, and damping waiting", async () => {
      const dialog = await open({
        adapterDebug,
        adapterExplain: explain({ reading: null, components: [], told: null, damping: { confirmSamples: 2, count: 0, held: false } }),
      });
      const chain = await within(dialog).findByRole("list", { name: i18n.t("adapter.explain.title") });
      expect(within(chain).getByText(i18n.t("adapter.explain.reading-none"))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.components-none"))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.told-none"))).toBeTruthy();
      expect(within(chain).getByText(i18n.t("adapter.explain.damping-idle", { required: 2 }))).toBeTruthy();
    });
  });

  it("shows a failed on-demand read with the adapter's own error", async () => {
    const dialog = await open({ adapterDebug });
    const base = globalThis.fetch as typeof fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input) === "/debug/adapters/acme/probe") {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: false, durationMs: 5, error: "selector matched nothing" }) };
        }
        return base(input, init);
      }),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("adapter.debug.probe") }));
    const result = await screen.findByTestId("adapter-probe-result");
    await waitFor(() => expect(result.textContent).toContain(i18n.t("adapter.debug.probe-failed", { error: "selector matched nothing" })));
  });
});
