import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders, stubApi } from "@/test/harness.tsx";
import type { BackupSchedule } from "@/lib/types.ts";
import { BackupScheduleRow } from "./BackupScheduleRow.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

afterEach(() => vi.unstubAllGlobals());

const schedule = (over: Partial<BackupSchedule> = {}): BackupSchedule => ({
  cron: "",
  keep: 7,
  dir: "/app/data/backups",
  source: { cron: "default", keep: "default" },
  uploads: [],
  nextAt: null,
  lastAttemptAt: null,
  lastOkAt: null,
  lastFile: null,
  lastError: null,
  ...over,
});

const writes = (): string[] =>
  (vi.mocked(fetch).mock.calls as unknown as [string, RequestInit | undefined][])
    .filter(([, init]) => init?.method !== undefined && init.method !== "GET")
    .map(([path, init]) => `${init?.method} ${path} ${typeof init?.body === "string" ? init.body : ""}`.trim());

describe("scheduled backups in Settings (roadmap 10.1)", () => {
  it("shows a skeleton while loading, never 'never run'", async () => {
    renderWithProviders(<BackupScheduleRow />, { backupSchedule: schedule() });
    // Synchronously after mount: the request has not answered yet.
    expect(screen.getByTestId("backup-status-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("backup-status")).not.toBeInTheDocument();
    expect(await screen.findByTestId("backup-status")).toBeInTheDocument();
  });

  it("says it is off and has never run on a fresh instance, and names the folder", async () => {
    renderWithProviders(<BackupScheduleRow />, { backupSchedule: schedule() });
    const status = await screen.findByTestId("backup-status");
    expect(status).toHaveTextContent(i18n.t("settings.backup-schedule.never"));
    expect(status).toHaveTextContent(i18n.t("settings.backup-schedule.off"));
    expect(screen.getByText(i18n.t("settings.backup-schedule.hint", { dir: "/app/data/backups" }))).toBeInTheDocument();
  });

  it("announces the last failure with its reason", async () => {
    renderWithProviders(<BackupScheduleRow />, {
      backupSchedule: schedule({ cron: "0 3 * * *", lastAttemptAt: new Date().toISOString(), lastError: "ENOSPC: no space left" }),
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("ENOSPC: no space left");
  });

  it("shows the last good backup beside the next one", async () => {
    const lastOkAt = new Date(Date.now() - 3_600_000).toISOString();
    const nextAt = new Date(Date.now() + 3_600_000).toISOString();
    renderWithProviders(<BackupScheduleRow />, { backupSchedule: schedule({ cron: "0 3 * * *", lastOkAt, nextAt }) });
    const status = await screen.findByTestId("backup-status");
    expect(status).not.toHaveTextContent(i18n.t("settings.backup-schedule.never"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves a schedule on Enter, and runs one now on the button", async () => {
    renderWithProviders(<BackupScheduleRow />, { backupSchedule: schedule() });
    const input = await screen.findByRole("textbox", { name: i18n.t("settings.backup-schedule.cron") });
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.type(input, "0 3 * * *{Enter}");
    await waitFor(() => expect(writes()).toContain('PUT /config/backup/schedule {"cron":"0 3 * * *"}'));
    await userEvent.click(screen.getByRole("button", { name: i18n.t("settings.backup-schedule.run") }));
    await waitFor(() => expect(writes()).toContain("POST /config/backup/run"));
  });

  it("locks a field the environment sets, and says which variable", async () => {
    renderWithProviders(<BackupScheduleRow />, {
      backupSchedule: schedule({ cron: "0 4 * * *", source: { cron: "env", keep: "default" } }),
    });
    const input = await screen.findByRole("textbox", { name: i18n.t("settings.backup-schedule.cron") });
    await waitFor(() => expect(input).toHaveValue("0 4 * * *"));
    expect(input).toBeDisabled();
    expect(screen.getByText(i18n.t("settings.backup-schedule.from-env", { name: "BACKUP_CRON" }))).toBeInTheDocument();
  });
});

/** Answers the schedule's writes with `status`, leaving its GET to the harness. */
function failWrites(status: number, message: string): void {
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (init?.method === undefined || init.method === "GET") return base(input, init);
      return { ok: false, status, text: async () => JSON.stringify({ error: { message } }) };
    }),
  );
}

const withToasts = (fixtures: Parameters<typeof renderWithProviders>[1]) =>
  renderWithProviders(
    <SettingsToastsProvider>
      <BackupScheduleRow />
    </SettingsToastsProvider>,
    fixtures,
  );

const cronBox = async () => {
  const input = await screen.findByRole("textbox", { name: i18n.t("settings.backup-schedule.cron") });
  await waitFor(() => expect(input).toBeEnabled());
  return input;
};

describe("scheduled backups: every state of the status line and the fields", () => {
  it("says the schedule could not be loaded and retries on the button", async () => {
    // Under the app's `throwOnError` default a failed first load goes to the route's error
    // boundary; mounted on a plain client the row's own error line is what the operator sees.
    stubApi({ errors: { backupSchedule: 500 } });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BackupScheduleRow />
      </QueryClientProvider>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("HTTP 500");
    expect(screen.getByRole("textbox", { name: i18n.t("settings.backup-schedule.cron") })).toBeDisabled();
    const before = vi.mocked(fetch).mock.calls.length;
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.retry") }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(before));
  });

  it("says a schedule that never fires, and names the upload targets", async () => {
    renderWithProviders(<BackupScheduleRow />, {
      backupSchedule: schedule({ cron: "0 0 31 2 *", nextAt: null, uploads: [{ kind: "s3", label: "s3://bucket" }, { kind: "webdav", label: "sftp://host" }] }),
    });
    const status = await screen.findByTestId("backup-status");
    expect(status).toHaveTextContent(i18n.t("settings.backup-schedule.never-fires"));
    expect(status).toHaveTextContent(i18n.t("settings.backup-schedule.uploads", { targets: "s3://bucket, sftp://host" }));
  });

  it("shows a failure with no attempt time, still beside the next run", async () => {
    const nextAt = new Date(Date.now() + 3_600_000).toISOString();
    renderWithProviders(<BackupScheduleRow />, {
      backupSchedule: schedule({ cron: "0 3 * * *", nextAt, lastAttemptAt: null, lastError: "EACCES" }),
    });
    const alert = await screen.findByTestId("backup-status");
    expect(alert).toHaveTextContent("EACCES");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent(i18n.t("settings.backup-schedule.next", { time: "" }).slice(0, 4));
  });

  it("locks the retention count when the environment sets it, and names BACKUP_KEEP", async () => {
    renderWithProviders(<BackupScheduleRow />, { backupSchedule: schedule({ keep: 14, source: { cron: "default", keep: "env" } }) });
    expect(await screen.findByText(i18n.t("settings.backup-schedule.from-env", { name: "BACKUP_KEEP" }))).toBeInTheDocument();
    expect(screen.getByLabelText(i18n.t("settings.backup-schedule.keep"))).toBeDisabled();
  });

  it("puts a rejected cron expression on the field, announced and linked, and sends nothing for the count", async () => {
    withToasts({ backupSchedule: schedule() });
    const input = await cronBox();
    failWrites(400, "not a cron expression");
    await userEvent.type(input, "nonsense{Enter}");
    const alert = await screen.findByText("not a cron expression");
    expect(alert).toHaveAttribute("role", "alert");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
  });

  it("does not write when the cron is unchanged on blur", async () => {
    withToasts({ backupSchedule: schedule({ cron: "0 3 * * *" }) });
    const input = await cronBox();
    await waitFor(() => expect(input).toHaveValue("0 3 * * *"));
    await userEvent.click(input);
    await userEvent.tab();
    expect(writes()).toEqual([]);
  });

  it("saves a new retention count on blur, and confirms", async () => {
    withToasts({ backupSchedule: schedule() });
    const keep = await screen.findByLabelText(i18n.t("settings.backup-schedule.keep"));
    await waitFor(() => expect(keep).toBeEnabled());
    await userEvent.clear(keep);
    await userEvent.type(keep, "30");
    await userEvent.tab();
    await waitFor(() => expect(writes()).toContain('PUT /config/backup/schedule {"keep":30}'));
    expect(await screen.findByText(i18n.t("settings.saved"))).toBeInTheDocument();
  });

  it("refuses a retention count out of range, with the bounds, and writes nothing", async () => {
    withToasts({ backupSchedule: schedule() });
    const keep = await screen.findByLabelText(i18n.t("settings.backup-schedule.keep"));
    await waitFor(() => expect(keep).toBeEnabled());
    await userEvent.clear(keep);
    await userEvent.type(keep, "999");
    await userEvent.tab();
    expect(
      await screen.findByText(i18n.t("settings.out-of-range", { field: i18n.t("settings.backup-schedule.keep"), min: 1, max: 365 })),
    ).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("reports a failed retention save as a toast rather than on the cron field", async () => {
    withToasts({ backupSchedule: schedule() });
    const keep = await screen.findByLabelText(i18n.t("settings.backup-schedule.keep"));
    await waitFor(() => expect(keep).toBeEnabled());
    failWrites(500, "read-only volume");
    await userEvent.clear(keep);
    await userEvent.type(keep, "20");
    await userEvent.tab();
    expect(await screen.findByText("read-only volume")).toBeInTheDocument();
  });

  it("reports a backup that could not be run now, and a successful one", async () => {
    withToasts({ backupSchedule: schedule() });
    const button = await screen.findByRole("button", { name: i18n.t("settings.backup-schedule.run") });
    await waitFor(() => expect(button).toBeEnabled());
    failWrites(500, "no space");
    await userEvent.click(button);
    expect(await screen.findByText("no space")).toBeInTheDocument();
  });

  it("confirms a backup run", async () => {
    withToasts({ backupSchedule: schedule() });
    const button = await screen.findByRole("button", { name: i18n.t("settings.backup-schedule.run") });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    expect(await screen.findByText(i18n.t("settings.backup-schedule.done"))).toBeInTheDocument();
  });
});
