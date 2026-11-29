import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import type { SentRecord } from "@/lib/types.ts";
import { DeliveryLog } from "./DeliveryLog.tsx";

const record = (over: Partial<SentRecord> = {}): SentRecord => ({
  providerId: "github",
  channel: "telegram",
  kind: "status_change",
  text: "GitHub is down",
  sentAt: "2026-09-07T14:02:11Z",
  ok: false,
  ...over,
});

const status = { providers: [providerFixture()], pollIntervalMinutes: 3 };
const config = {
  services: [],
  polling: { intervalMinutes: 3, requestTimeoutSeconds: 8, maxRetries: 3, failureThreshold: 5 },
  channels: [{ id: "telegram", enabled: true, fields: [], locale: "", template: "" }],
  routing: { rules: [], invalid: 0 },
};

/** A log of `total` sends, answering with whichever page the query asks for. */
const paged = (total: number) => (path: string) => {
  const url = new URL(`http://localhost${path}`);
  const page = Number(url.searchParams.get("page") ?? "1");
  return {
    page: { items: [record({ sentAt: `2026-09-07T14:02:${String(page).padStart(2, "0")}Z` })], page, pageSize: 25, total },
    counts: { all: total, sent: 0, failed: total },
  };
};

const rowsRegion = () => within(screen.getByRole("region", { name: i18n.t("delivery.rows") }));

afterEach(() => vi.unstubAllGlobals());

const logUrls = (): string[] =>
  (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes("/notifications/log"));

const pagesRequested = (): string[] =>
  (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((call) => String(call[0]))
    .filter((url) => url.includes("/notifications/log"))
    .map((url) => new URL(`http://localhost${url}`).searchParams.get("page") ?? "");

describe("DeliveryLog pagination", () => {
  it("steps through the pages with the arrows and the numbered links", async () => {
    const user = userEvent.setup();
    // 400 sends over 25 a page is sixteen pages, which is enough for a gap.
    renderWithProviders(<DeliveryLog />, { status, config, deliveryLog: paged(400) });
    await rowsRegion().findByText(i18n.t("delivery.result.failed"));
    expect(screen.getByText(/more pages/i)).toBeInTheDocument();

    await user.click(screen.getByLabelText(i18n.t("pagination.next")));
    await waitFor(() => expect(pagesRequested()).toContain("2"));
    await user.click(screen.getByLabelText(i18n.t("pagination.previous")));
    await waitFor(() => expect(pagesRequested().filter((page) => page === "1").length).toBeGreaterThan(0));
    await user.click(screen.getByText("16"));
    await waitFor(() => expect(pagesRequested()).toContain("16"));
  });
});

describe("DeliveryLog filters and rows", () => {
  it("opens on the outcome a link names, and ignores one it does not know", async () => {
    renderWithProviders(<DeliveryLog />, { status, config, deliveryLog: paged(1) }, "/", "/?state=bogus");
    const group = await screen.findByRole("radiogroup", { name: i18n.t("delivery.filter.state") });
    expect(within(group).getByRole("radio", { name: (name) => name.startsWith(i18n.t("delivery.state.failed")) })).toBeChecked();
  });

  it("switches outcome from the pills and back to every channel from the select", async () => {
    const user = userEvent.setup();
    renderWithProviders(<DeliveryLog />, { status, config, deliveryLog: paged(1) });
    const group = await screen.findByRole("radiogroup", { name: i18n.t("delivery.filter.state") });
    await user.click(within(group).getByRole("radio", { name: (name) => name.startsWith(i18n.t("delivery.state.sent")) }));
    await waitFor(() => expect(window.location.hash).toContain("state=sent"));

  });

  it("goes back to every channel from the select", async () => {
    const user = userEvent.setup();
    renderWithProviders(<DeliveryLog />, { status, config, deliveryLog: paged(1) });
    await user.click(await screen.findByRole("combobox", { name: i18n.t("delivery.filter.channel") }));
    await user.click(await screen.findByRole("option", { name: "telegram" }));
    await waitFor(() => expect(logUrls().at(-1)).toContain("channel=telegram"));
    await user.click(await screen.findByRole("combobox", { name: i18n.t("delivery.filter.channel") }));
    await user.click(await screen.findByRole("option", { name: i18n.t("delivery.channel.all") }));
    // The unfiltered page is still cached, so the proof is the control, not a request.
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: i18n.t("delivery.filter.channel") })).toHaveTextContent(
        i18n.t("delivery.channel.all"),
      ),
    );
  });

  it("names an unknown provider by its id, expands a row and folds it again", async () => {
    const user = userEvent.setup();
    renderWithProviders(<DeliveryLog />, {
      status,
      config,
      deliveryLog: {
        page: {
          items: [record({ providerId: "ghost", ok: true, attempts: 3, text: "recovered text" })],
          page: 1,
          pageSize: 25,
          total: 1,
        },
        counts: { all: 1, sent: 1, failed: 0 },
      },
    }, "/", "/?state=all");
    const row = await rowsRegion().findByRole("button", { name: (name) => name.includes("ghost") });
    await user.click(row);
    expect(await screen.findByText(i18n.t("delivery.attempts.recovered", { attempts: 3 }))).toBeInTheDocument();
    await user.click(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
  });
});
