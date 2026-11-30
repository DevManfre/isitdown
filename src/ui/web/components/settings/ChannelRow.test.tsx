import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { DescribedChannel } from "@/lib/types.ts";
import { ChannelRow, ChannelSummary, channelRank } from "./ChannelRow.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

const push = vi.hoisted(() => ({
  supported: true,
  subscribe: vi.fn(),
}));
// The browser's Push API is the edge here: happy-dom has no service worker, so the two
// functions that talk to it are stood in for. Everything the channel row does with them is real.
vi.mock("@/lib/push.ts", async (original) => ({
  ...(await original<typeof import("@/lib/push.ts")>()),
  pushSupported: () => push.supported,
  subscribeThisBrowser: (key: string) => push.subscribe(key),
}));

type Call = { method: string; path: string; body?: any };
type Answer = { status?: number; body?: unknown };

const channel = (over: Partial<DescribedChannel> = {}): DescribedChannel => ({
  id: "telegram",
  enabled: false,
  locale: "",
  template: "",
  fields: [{ name: "botToken", envVar: "TELEGRAM_BOT_TOKEN", isSet: true }],
  ...over,
});

function mount(ch: DescribedChannel, answers: Record<string, Answer> = {}, devices: unknown[] = []) {
  renderWithProviders(
    <SettingsToastsProvider>
      <ChannelRow channel={ch} open={true} onOpenChange={() => {}} />
    </SettingsToastsProvider>,
    { config: (path: string) => (path === "/config/push/subscriptions" ? { devices } : { channels: [ch] }) },
  );
  const calls: Call[] = [];
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const path = String(input);
      const answer = answers[`${method} ${path}`];
      if (method !== "GET") {
        calls.push({ method, path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      }
      if (answer === undefined) return method === "GET" ? base(input, init) : { ok: true, status: 200, text: async () => "{}" };
      const status = answer.status ?? 200;
      return { ok: status < 400, status, text: async () => JSON.stringify(answer.body ?? {}) };
    }),
  );
  return calls;
}

const toastText = (text: string) => screen.findByText(text);
const fail = (message: string): Answer => ({ status: 500, body: { error: { message } } });
const failed = (message: string) => i18n.t("channel.secret-failed", { error: message });

beforeEach(() => {
  push.supported = true;
  push.subscribe.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("channel row state", () => {
  it("says which of its credentials are set, optional or missing, and badges an incomplete channel", () => {
    mount(
      channel({
        id: "webhook",
        fields: [
          { name: "url", envVar: "HOOK_URL", isSet: false },
          { name: "signingSecret", envVar: "HOOK_SECRET", isSet: false, optional: true },
          { name: "token", envVar: "HOOK_TOKEN", isSet: true },
        ],
      }),
    );
    expect(screen.getByText(i18n.t("channel.env-incomplete"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("channel.env-missing"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("channel.env-optional"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("channel.env-set"))).toBeInTheDocument();
    // Only the credential that is set can be cleared.
    expect(screen.getAllByRole("button", { name: i18n.t("action.clear") })).toHaveLength(1);
  });

  it("counts a missing optional credential as configured: ready, not incomplete", () => {
    mount(channel({ fields: [{ name: "signingSecret", envVar: "S", isSet: false, optional: true }] }));
    expect(screen.getByText(i18n.t("channel.ready"))).toBeInTheDocument();
  });

  it("shows the id for a channel the dashboard has no name for, and no Save for a fieldless one", () => {
    mount(channel({ id: "carrier-pigeon", fields: [] }));
    expect(screen.getByText("carrier-pigeon")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("action.save") })).toBeNull();
  });

  it("ranks active, then configured, then incomplete", () => {
    const on = channel({ enabled: true });
    const ready = channel();
    const incomplete = channel({ fields: [{ name: "x", envVar: "X", isSet: false }] });
    expect([incomplete, ready, on].sort((a, b) => channelRank(a) - channelRank(b))).toEqual([on, ready, incomplete]);
  });

  it("summarises how many channels are on and names them, or says none is", () => {
    const { unmount } = renderWithProviders(
      <ChannelSummary channels={[channel({ enabled: true }), channel({ id: "carrier", enabled: true }), channel({ id: "slack" })]} />,
    );
    expect(screen.getByText(i18n.t("channel.summary.count", { count: 2, total: 3 }))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("channel.summary.sending", { channels: `${i18n.t("channel.name.telegram")} · carrier` }))).toBeInTheDocument();
    unmount();
  });
});

describe("channel row writes", () => {
  it("turns a channel on and confirms it by name", async () => {
    const calls = mount(channel());
    const name = i18n.t("channel.name.telegram");
    await userEvent.click(screen.getByRole("switch", { name: `${name} — ${i18n.t("channel.disabled")}` }));
    expect(await toastText(i18n.t("toast.channel.enabled", { name }))).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/config/channels/telegram", body: { enabled: true } });
  });

  it("reports a switch the server refused", async () => {
    mount(channel(), { "PATCH /config/channels/telegram": fail("read-only") });
    await userEvent.click(screen.getByRole("switch"));
    expect(await toastText(failed("read-only"))).toBeInTheDocument();
  });

  it("saves a typed credential to the secrets route and clears the box", async () => {
    const calls = mount(channel());
    const box = screen.getByLabelText("botToken", { selector: "input[type=password]" });
    await userEvent.type(box, " 123:abc ");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    expect(await toastText(i18n.t("channel.secret-saved"))).toBeInTheDocument();
    expect(calls).toEqual([{ method: "PUT", path: "/config/channels/telegram/secrets", body: { fields: { botToken: "123:abc" } } }]);
    expect(box).toHaveValue("");
  });

  it("renames the variable first and only then writes the credential, and says when the secret save fails", async () => {
    const calls = mount(channel(), { "PUT /config/channels/telegram/secrets": fail("no disk") });
    await userEvent.type(screen.getByLabelText("botToken", { selector: "input[type=password]" }), "secret");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("channel.env-var-toggle") }));
    await userEvent.type(screen.getByLabelText(i18n.t("field.env-var")), "MY_TOKEN");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    expect(await toastText(failed("no disk"))).toBeInTheDocument();
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "PATCH /config/channels/telegram",
      "PUT /config/channels/telegram/secrets",
    ]);
    expect(calls[0]!.body).toEqual({ fields: { botTokenEnv: "MY_TOKEN" } });
  });

  it("writes nothing and tries no secret when the rename itself is refused", async () => {
    const calls = mount(channel(), { "PATCH /config/channels/telegram": fail("bad variable name") });
    await userEvent.type(screen.getByLabelText("botToken", { selector: "input[type=password]" }), "secret");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("channel.env-var-toggle") }));
    await userEvent.type(screen.getByLabelText(i18n.t("field.env-var")), "bad name");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    expect(await toastText(failed("bad variable name"))).toBeInTheDocument();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  it("does not write whitespace-only input", async () => {
    const calls = mount(channel());
    await userEvent.type(screen.getByLabelText("botToken", { selector: "input[type=password]" }), "   ");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.save") }));
    expect(calls).toEqual([]);
  });

  it("sends a test and reports success, or the channel's own error", async () => {
    mount(channel(), { "POST /config/channels/telegram/test": { body: { ok: false, error: "chat not found" } } });
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    expect(await toastText(i18n.t("channel.test-failed", { error: "chat not found" }))).toBeInTheDocument();
  });

  it("confirms a test that went through", async () => {
    mount(channel(), { "POST /config/channels/telegram/test": { body: { ok: true } } });
    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.send-test") }));
    expect(await toastText(i18n.t("channel.test-ok"))).toBeInTheDocument();
  });
});

describe("clearing a credential", () => {
  const clearButton = () => screen.getByRole("button", { name: i18n.t("action.clear") });

  it("marks it missing at once, and Undo puts it back without a request", async () => {
    const calls = mount(channel());
    await userEvent.click(clearButton());
    expect(screen.getByText(i18n.t("channel.env-missing"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("action.clear") })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.undo") }));
    expect(screen.getByText(i18n.t("channel.env-set"))).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("sends the delete once the undo window closes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mount(channel());
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(clearButton());
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(7000);
    await waitFor(() => expect(calls).toEqual([{ method: "DELETE", path: "/config/channels/telegram/secrets/botToken", body: undefined }]));
  });

  it("reports a refused delete", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount(channel(), { "DELETE /config/channels/telegram/secrets/botToken": fail("locked") });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(clearButton());
    await vi.advanceTimersByTimeAsync(7000);
    expect(await toastText(failed("locked"))).toBeInTheDocument();
  });
});

describe("what a channel says", () => {
  const template = () => screen.getByLabelText(i18n.t("channel.template"));

  it("saves an edited template on blur and says so", async () => {
    const calls = mount(channel());
    await userEvent.type(template(), "Heads up");
    await userEvent.tab();
    expect(await screen.findByText(i18n.t("channel.template.saved"))).toBeInTheDocument();
    expect(calls).toEqual([{ method: "PATCH", path: "/config/channels/telegram", body: { template: "Heads up" } }]);
  });

  it("shows the server's sentence when the template is refused, and nothing when it is unchanged", async () => {
    const calls = mount(channel({ template: "kept" }), { "PATCH /config/channels/telegram": fail("unknown token {{nope}}") });
    await userEvent.click(template());
    await userEvent.tab();
    expect(calls).toEqual([]);
    await userEvent.type(template(), "x");
    await userEvent.tab();
    expect(await screen.findByText(i18n.t("channel.message.failed", { error: "unknown token {{nope}}" }))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("channel.template.saved"))).toBeNull();
  });

  it("gives a channel its own language, and 'default' hands it back to the fleet's", async () => {
    const calls = mount(channel({ locale: "it" }));
    await userEvent.click(screen.getByRole("combobox", { name: i18n.t("channel.locale") }));
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("channel.locale.default") }));
    await waitFor(() => expect(calls).toEqual([{ method: "PATCH", path: "/config/channels/telegram", body: { locale: "" } }]));
  });

  it("writes the chosen locale when one is picked", async () => {
    const calls = mount(channel());
    await userEvent.click(screen.getByRole("combobox", { name: i18n.t("channel.locale") }));
    await userEvent.click(await screen.findByRole("option", { name: "it" }));
    await waitFor(() => expect(calls[0]?.body).toEqual({ locale: "it" }));
  });
});

describe("browser push devices", () => {
  const webpush = (enabled = false) => channel({ id: "webpush", enabled, fields: [] });
  const key = { "GET /config/push": { body: { publicKey: "abc" } } };
  const sub = { endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" }, label: "Chrome" };

  it("explains that this browser cannot do push, and still offers the test", () => {
    push.supported = false;
    mount(webpush());
    expect(screen.getByText(i18n.t("push.unsupported"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: i18n.t("action.send-test") })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("push.enable") })).toBeNull();
  });

  it("registers this browser and warns that the channel is still off", async () => {
    push.subscribe.mockResolvedValue(sub);
    const calls = mount(webpush(false), key);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("push.enable") }));
    expect(await toastText(i18n.t("push.registered-channel-off"))).toBeInTheDocument();
    expect(push.subscribe).toHaveBeenCalledWith("abc");
    expect(calls).toContainEqual({ method: "POST", path: "/config/push/subscriptions", body: sub });
  });

  it("says plainly that push is on when the channel is already enabled", async () => {
    push.subscribe.mockResolvedValue(sub);
    mount(webpush(true), key);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("push.enable") }));
    expect(await toastText(i18n.t("push.enabled"))).toBeInTheDocument();
  });

  it.each([
    ["denied", "push.denied"],
    ["push-service", "push.push-service"],
    ["push-service-brave", "push.push-service-brave"],
  ])("explains a '%s' refusal in words", async (reason, copy) => {
    push.subscribe.mockRejectedValue(new Error(reason));
    mount(webpush(), key);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("push.enable") }));
    expect(await toastText(i18n.t(copy))).toBeInTheDocument();
  });

  it("quotes an unrecognised failure verbatim", async () => {
    push.subscribe.mockRejectedValue(new Error("quota exceeded"));
    mount(webpush(), key);
    await userEvent.click(screen.getByRole("button", { name: i18n.t("push.enable") }));
    expect(await toastText(i18n.t("push.failed", { error: "quota exceeded" }))).toBeInTheDocument();
  });

  it("lists registered devices, hides a removed one at once and deletes it after the undo window", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mount(webpush(true), {}, [{ id: "d1", label: "Firefox · Linux", createdAt: "2026-01-01T00:00:00Z" }]);
    expect(await screen.findByText("Firefox · Linux")).toBeInTheDocument();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole("button", { name: i18n.t("action.remove") }));
    expect(screen.queryByText("Firefox · Linux")).toBeNull();
    expect(screen.getByText(i18n.t("push.no-devices"))).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(7000);
    await waitFor(() => expect(calls).toContainEqual({ method: "DELETE", path: "/config/push/subscriptions/d1", body: undefined }));
  });

  it("keeps the device when Undo is pressed", async () => {
    const calls = mount(webpush(true), {}, [{ id: "d1", label: "Firefox · Linux", createdAt: "2026-01-01T00:00:00Z" }]);
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.remove") }));
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("action.undo") }));
    expect(await screen.findByText("Firefox · Linux")).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("says there are no devices on a fresh install", async () => {
    mount(webpush());
    expect(await screen.findByText(i18n.t("push.no-devices"))).toBeInTheDocument();
    const row = screen.getByRole("button", { name: i18n.t("push.enable") }).parentElement!;
    expect(within(row).getByRole("button", { name: i18n.t("action.send-test") })).toBeInTheDocument();
  });
});
