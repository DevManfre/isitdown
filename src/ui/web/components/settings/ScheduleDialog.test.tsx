import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { ScheduleDialog } from "@/components/settings/ScheduleDialog.tsx";
import type { ServiceDefinition } from "@/lib/types.ts";

type RecordedCall = { path: string; method: string; body?: unknown };

/** Records every write and answers `PATCH <path>` with `reply` (a status other than 200 fails it). */
function interceptPatch(path: string, status = 200): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({
        path: String(input),
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      if (String(input) === path) {
        return { ok: status === 200, status, text: async () => (status === 200 ? "{}" : "boom") };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    }),
  );
  return calls;
}

const service = (over: Partial<ServiceDefinition> = {}): ServiceDefinition =>
  ({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://github.example.com",
    enabled: true,
    components: [],
    scopeToComponents: false,
    ...over,
  }) as ServiceDefinition;

const open = async (svc: ServiceDefinition) => {
  renderWithProviders(<ScheduleDialog service={svc} trigger={<button type="button">open schedule</button>} />);
  await userEvent.click(screen.getByRole("button", { name: "open schedule" }));
  return screen.findByRole("dialog");
};

const discardDialog = () => screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") });

const save = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: i18n.t("action.save") });
const add = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: i18n.t("schedule.mute.add") });

afterEach(() => vi.unstubAllGlobals());

describe("ScheduleDialog", () => {
  it("lists stored mutes and windows, flags a finished window, and removes a row before saving", async () => {
    const dialog = await open(
      service({
        muteSchedules: [
          { days: ["mon", "wed"], start: "01:00", end: "03:00", timeZone: "Europe/Rome" },
          { from: "2026-12-01T10:00:00.000Z", until: "2026-12-01T12:00:00.000Z" },
        ],
        maintenanceWindows: [
          { title: "", startsAt: "2020-01-01T10:00:00.000Z", endsAt: "2020-01-01T11:00:00.000Z" },
          { title: "Upgrade", startsAt: "2099-01-01T10:00:00.000Z", endsAt: "2099-01-01T11:00:00.000Z" },
        ],
      }),
    );
    const calls = interceptPatch("/config/services/github");
    expect(within(dialog).getAllByText(/01:00/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(new RegExp(i18n.t("schedule.window.untitled")))).toBeTruthy();
    // Only the window already over carries the "over" marker.
    expect(within(dialog).getAllByText(new RegExp(i18n.t("schedule.window.over")))).toHaveLength(1);
    expect(save(dialog)).toHaveProperty("disabled", true);

    const row = within(dialog).getByText(/Upgrade/).closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button"));
    expect(within(dialog).queryByText(/Upgrade/)).toBeNull();
    await userEvent.click(save(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({
      muteSchedules: expect.any(Array),
      maintenanceWindows: [expect.objectContaining({ title: "" })],
    });
  });

  it("saving an emptied calendar sends null, which the server stores as no schedule", async () => {
    const dialog = await open(
      service({ muteSchedules: [{ days: ["mon"], start: "01:00", end: "03:00", timeZone: "UTC" }] }),
    );
    const calls = interceptPatch("/config/services/github");
    await userEvent.click(within(dialog.querySelector("li") as HTMLElement).getByRole("button"));
    expect(within(dialog).getByText(i18n.t("schedule.mute.empty"))).toBeTruthy();
    await userEvent.click(save(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ muteSchedules: null, maintenanceWindows: null });
  });

  it("refuses a weekly mute whose start equals its end, naming the times", async () => {
    const dialog = await open(service());
    await userEvent.click(within(within(dialog).getByLabelText(i18n.t("schedule.mute.days"))).getAllByRole("button")[0]!);
    const end = within(dialog).getByLabelText(i18n.t("schedule.mute.end"));
    await userEvent.clear(end);
    await userEvent.type(end, "02:00");
    await userEvent.click(add(dialog));
    expect(within(dialog).getByRole("alert").textContent).toBe(i18n.t("schedule.mute.need-times"));
  });

  it("adds a one-off mute from two instants, and refuses an unordered or incomplete one", async () => {
    const dialog = await open(service());
    const calls = interceptPatch("/config/services/github");
    await userEvent.click(within(dialog).getByRole("radio", { name: i18n.t("schedule.mute.once") }));

    // Incomplete: both empty.
    await userEvent.click(add(dialog));
    expect(within(dialog).getByRole("alert").textContent).toBe(i18n.t("schedule.need-order"));

    const from = within(dialog).getByLabelText(i18n.t("schedule.from"), { selector: "#schedule-from" });
    const until = within(dialog).getByLabelText(i18n.t("schedule.until"), { selector: "#schedule-until" });
    await userEvent.type(from, "2026-12-01T12:00");
    await userEvent.type(until, "2026-12-01T10:00");
    await userEvent.click(add(dialog));
    expect(until.getAttribute("aria-invalid")).toBe("true");

    await userEvent.clear(until);
    await userEvent.type(until, "2026-12-01T13:00");
    await userEvent.click(add(dialog));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect((from as HTMLInputElement).value).toBe("");

    await userEvent.click(save(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({
      muteSchedules: [
        {
          from: new Date("2026-12-01T12:00").toISOString(),
          until: new Date("2026-12-01T13:00").toISOString(),
        },
      ],
      maintenanceWindows: null,
    });
  });

  it("asks before discarding edits, keeps them on 'keep editing', and drops them on discard", async () => {
    const dialog = await open(service());
    await userEvent.click(within(within(dialog).getByLabelText(i18n.t("schedule.mute.days"))).getAllByRole("button")[0]!);
    await userEvent.click(add(dialog));

    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    const confirm = await discardDialog();
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.keep-editing") }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: i18n.t("dialog.discard.title") })).toBeNull());
    expect(screen.getByRole("dialog", { name: i18n.t("schedule.title", { name: "GitHub" }) })).toBeTruthy();

    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: i18n.t("action.cancel") }));
    await userEvent.click(within(await discardDialog()).getByRole("button", { name: i18n.t("action.discard") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes straight away when nothing was changed", async () => {
    const dialog = await open(service());
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the server's failure in the dialog and keeps it open", async () => {
    const dialog = await open(service());
    interceptPatch("/config/services/github", 500);
    await userEvent.type(within(dialog).getByLabelText(i18n.t("schedule.window.title")), "Deploy");
    const starts = within(dialog).getByLabelText(i18n.t("schedule.from"), { selector: "#schedule-starts" });
    const ends = within(dialog).getByLabelText(i18n.t("schedule.until"), { selector: "#schedule-ends" });
    await userEvent.type(starts, "2026-12-01T10:00");
    await userEvent.type(ends, "2026-12-01T11:00");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("schedule.window.add") }));
    await userEvent.click(save(dialog));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(i18n.t("toast.failed", { error: "HTTP 500" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("refuses a window with an end but no start", async () => {
    const dialog = await open(service());
    await userEvent.type(within(dialog).getByLabelText(i18n.t("schedule.until"), { selector: "#schedule-ends" }), "2026-12-01T11:00");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("schedule.window.add") }));
    expect(within(dialog).getByRole("alert").textContent).toBe(i18n.t("schedule.need-order"));
  });
});
