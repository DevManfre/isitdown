import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";
import { OperatorSeriesRows } from "./OperatorSeriesRows.tsx";

afterEach(() => vi.unstubAllGlobals());

const writes = (): string[] =>
  (vi.mocked(fetch).mock.calls as unknown as [string, RequestInit | undefined][])
    .filter(([, init]) => init?.method !== undefined && init.method !== "GET")
    .map(([path, init]) => `${init?.method} ${path} ${typeof init?.body === "string" ? init.body : ""}`.trim());

describe("Settings → Data → Your metrics (roadmap 6.11)", () => {
  it("says there are none yet, and adds a Prometheus series", async () => {
    renderWithProviders(<OperatorSeriesRows />, {});
    expect(await screen.findByText(i18n.t("series.settings.none"))).toBeInTheDocument();
    const add = screen.getByRole("button", { name: i18n.t("series.add.action") });
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.name")), "API 5xx");
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.unit")), "%");
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.url")), "http://prometheus:9090");
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.query")), "sum(up)");
    await userEvent.click(add);
    await waitFor(() =>
      expect(writes()).toContain(
        'POST /config/series {"source":"prometheus","name":"API 5xx","unit":"%","url":"http://prometheus:9090","query":"sum(up)"}',
      ),
    );
  });

  it("lists declared series with how many points a CSV one holds", async () => {
    renderWithProviders(<OperatorSeriesRows />, {
      operatorSeries: {
        series: [{ id: 3, name: "Checkout errors", unit: "", source: "csv", url: null, query: null, points: 120, createdAt: "2026-11-01T00:00:00Z" }],
      },
    });
    expect(await screen.findByText("Checkout errors")).toBeInTheDocument();
    expect(screen.getByText(i18n.t("series.points", { count: 120 }))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("series.remove", { name: "Checkout errors" }) })).toBeInTheDocument();
  });

  const prom = { id: 1, name: "Latency", unit: "ms", source: "prometheus", url: "http://p:9090", query: "up", points: 0, createdAt: "2026-11-01T00:00:00Z" };

  const mount = (fixtures: Parameters<typeof renderWithProviders>[1]) =>
    renderWithProviders(
      <SettingsToastsProvider>
        <OperatorSeriesRows />
      </SettingsToastsProvider>,
      fixtures,
    );

  /** Writes answer `status`, reads fall through to the fixtures. */
  const failWrites = (status: number, message: string): void => {
    const base = globalThis.fetch as typeof fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === undefined || init.method === "GET") return base(input, init);
        return { ok: false, status, text: async () => JSON.stringify({ error: { message } }) };
      }),
    );
  };

  it("labels a Prometheus series by its source, not by a point count", async () => {
    mount({ operatorSeries: { series: [prom] } });
    const row = (await screen.findByText("Latency")).closest("li")!;
    expect(row).toHaveTextContent(i18n.t("series.source.prometheus"));
    expect(row).not.toHaveTextContent(/points/i);
  });

  it("hides a removed series at once, sends the delete when the undo window closes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount({ operatorSeries: { series: [prom] } });
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(
        await screen.findByRole("button", { name: i18n.t("series.remove", { name: "Latency" }) }),
      );
      expect(screen.queryByText("Latency")).toBeNull();
      expect(writes()).toEqual([]);
      await vi.advanceTimersByTimeAsync(7000);
      await waitFor(() => expect(writes()).toContain("DELETE /config/series/1"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("brings the series back and sends nothing when Undo is pressed", async () => {
    mount({ operatorSeries: { series: [prom] } });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("series.remove", { name: "Latency" }) }));
    expect(screen.queryByText("Latency", { selector: "span" })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.undo") }));
    expect(await screen.findByText("Latency", { selector: "span" })).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("puts a series back and reports the failure when the delete is refused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount({ operatorSeries: { series: [prom] } });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await screen.findByRole("button", { name: i18n.t("series.remove", { name: "Latency" }) }));
      failWrites(500, "locked");
      await vi.advanceTimersByTimeAsync(7000);
      expect(await screen.findByText(i18n.t("toast.failed", { error: "locked" }))).toBeInTheDocument();
      expect(await screen.findByText("Latency", { selector: "span" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds a CSV series from a file, naming it after the file when the name is empty", async () => {
    mount({});
    await userEvent.click(await screen.findByRole("radio", { name: i18n.t("series.source.csv") }));
    expect(screen.getByRole("button", { name: i18n.t("series.add.action") })).toBeDisabled();
    const file = new File(["timestamp,value\n2026-11-01T00:00:00Z,3"], "checkout-errors.csv", { type: "text/csv" });
    await userEvent.upload(document.querySelector<HTMLInputElement>("input[type=file]")!, file);
    await waitFor(() => expect(screen.getByLabelText(i18n.t("series.add.name"))).toHaveValue("checkout-errors"));
    await userEvent.click(screen.getByRole("button", { name: i18n.t("series.add.action") }));
    await waitFor(() =>
      expect(writes()).toContain(
        'POST /config/series {"source":"csv","name":"checkout-errors","unit":"","csv":"timestamp,value\\n2026-11-01T00:00:00Z,3"}',
      ),
    );
    expect(await screen.findByText(i18n.t("series.added", { name: "checkout-errors" }))).toBeInTheDocument();
    // The form is cleared for the next one.
    expect(screen.getByLabelText(i18n.t("series.add.name"))).toHaveValue("");
  });

  it("keeps a name the operator already typed when a CSV is picked", async () => {
    mount({});
    await userEvent.click(await screen.findByRole("radio", { name: i18n.t("series.source.csv") }));
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.name")), "Mine");
    await userEvent.upload(document.querySelector<HTMLInputElement>("input[type=file]")!, new File(["a,b"], "other.csv", { type: "text/csv" }));
    await waitFor(() => expect(screen.getByRole("button", { name: i18n.t("series.add.action") })).toBeEnabled());
    expect(screen.getByLabelText(i18n.t("series.add.name"))).toHaveValue("Mine");
  });

  it("shows the server's reason beside the field and links it with aria-describedby", async () => {
    mount({});
    await screen.findByText(i18n.t("series.settings.none"));
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.name")), "Bad");
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.url")), "http://p:9090");
    const query = screen.getByLabelText(i18n.t("series.add.query"));
    await userEvent.type(query, "oops(");
    failWrites(400, "parse error at 1:5");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("series.add.action") }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("parse error at 1:5");
    expect(query).toHaveAttribute("aria-invalid", "true");
    expect(query.getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("does not submit an incomplete form with Enter", async () => {
    mount({});
    await screen.findByText(i18n.t("series.settings.none"));
    await userEvent.type(screen.getByLabelText(i18n.t("series.add.name")), "Half{Enter}");
    expect(writes()).toEqual([]);
  });
});
