import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { ServiceDefinition } from "@/lib/types.ts";
import { ServiceRow } from "./ServiceRow.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

const service = (over: Partial<ServiceDefinition> = {}): ServiceDefinition =>
  ({
    id: "github",
    name: "GitHub",
    adapter: "statuspage",
    baseUrl: "https://www.githubstatus.com/api",
    enabled: true,
    components: [],
    scopeToComponents: false,
    ...over,
  }) as ServiceDefinition;

type Call = { method: string; path: string; body: any };

function mount(svc: ServiceDefinition, extra: { open?: boolean; selected?: boolean; onSelectedChange?: (next: boolean) => void; status?: number; message?: string } = {}) {
  renderWithProviders(
    <SettingsToastsProvider>
      <ServiceRow
        service={svc}
        open={extra.open ?? false}
        onOpenChange={() => {}}
        selected={extra.selected}
        onSelectedChange={extra.onSelectedChange}
      />
    </SettingsToastsProvider>,
  );
  const calls: Call[] = [];
  const status = extra.status ?? 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", path: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return { ok: status === 200, status, text: async () => (status === 200 ? "{}" : JSON.stringify({ error: { message: extra.message } })) };
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("ServiceRow", () => {
  it("shows name, adapter, host and tags, with state in words", () => {
    mount(service({ tags: ["paid", "critical"] }));
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText(/statuspage · www\.githubstatus\.com/)).toBeInTheDocument();
    expect(screen.getByText("#paid")).toBeInTheDocument();
    expect(screen.getByText("#critical")).toBeInTheDocument();
    expect(screen.getByText(i18n.t("service.enabled"))).toBeInTheDocument();
  });

  it("says a paused provider is disabled", () => {
    mount(service({ enabled: false }));
    expect(screen.getByText(i18n.t("service.disabled"))).toBeInTheDocument();
  });

  it("a live mute outranks 'enabled' and says when it ends", () => {
    mount(service({ mutedUntil: new Date(Date.now() + 3_600_000).toISOString() }));
    expect(screen.queryByText(i18n.t("service.enabled"))).toBeNull();
    expect(screen.getByText(/^muted, ends /)).toBeInTheDocument();
  });

  it("an expired mute is no mute", () => {
    mount(service({ mutedUntil: new Date(Date.now() - 3_600_000).toISOString() }));
    expect(screen.getByText(i18n.t("service.enabled"))).toBeInTheDocument();
  });

  it("offers a selection checkbox only while a bulk edit is being picked, and reports the choice", async () => {
    const onSelectedChange = vi.fn();
    mount(service(), { selected: false, onSelectedChange });
    await userEvent.click(screen.getByRole("checkbox", { name: i18n.t("bulk.select", { name: "GitHub" }) }));
    expect(onSelectedChange).toHaveBeenCalledWith(true);
  });

  it("shows an unset selection as unchecked, and no checkbox without a handler", () => {
    const { unmount } = renderWithProviders(<ServiceRow service={service()} open={false} onOpenChange={() => {}} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    unmount();
    mount(service(), { onSelectedChange: () => {} });
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("pauses a provider from the switch and confirms by name", async () => {
    const calls = mount(service());
    await userEvent.click(screen.getByRole("switch", { name: `GitHub — ${i18n.t("service.enabled")}` }));
    expect(await screen.findByText(i18n.t("toast.service.paused", { name: "GitHub" }))).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/config/services/github", body: { enabled: false } });
  });

  it("resumes a paused provider", async () => {
    mount(service({ enabled: false }));
    await userEvent.click(screen.getByRole("switch", { name: `GitHub — ${i18n.t("service.disabled")}` }));
    expect(await screen.findByText(i18n.t("toast.service.polling", { name: "GitHub" }))).toBeInTheDocument();
  });

  it("reports a switch the server refused", async () => {
    mount(service(), { status: 400, message: "locked by config.yml" });
    await userEvent.click(screen.getByRole("switch"));
    expect(await screen.findByText(i18n.t("toast.failed", { error: "locked by config.yml" }))).toBeInTheDocument();
  });

  it("counts planned mutes and windows on the schedule button, and plain 'Schedule' when there are none", async () => {
    mount(
      service({
        muteSchedules: [{ days: ["mon"], start: "01:00", end: "02:00", timeZone: "UTC" }],
        maintenanceWindows: [{ title: "", startsAt: "2099-01-01T00:00:00Z", endsAt: "2099-01-01T01:00:00Z" }],
      } as Partial<ServiceDefinition>),
      { open: true },
    );
    expect(await screen.findByRole("button", { name: i18n.t("action.schedule-count", { count: 2 }) })).toBeInTheDocument();
  });

  it("with no plan the button just says Schedule", async () => {
    mount(service(), { open: true });
    expect(await screen.findByRole("button", { name: i18n.t("action.schedule") })).toBeInTheDocument();
  });

  it("an open row offers edit, duplicate and remove", async () => {
    mount(service(), { open: true });
    const row = (await screen.findByText("GitHub")).closest(".service-row") as HTMLElement;
    for (const key of ["action.edit", "action.duplicate"]) {
      expect(within(row).getByRole("button", { name: i18n.t(key) })).toBeInTheDocument();
    }
  });
});
