import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { BulkEditDialog } from "@/components/settings/BulkEditDialog.tsx";

type RecordedCall = { path: string; method: string; body?: any };

function interceptBulk(status = 200): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      calls.push({
        path: String(input),
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      return { ok: status === 200, status, text: async () => (status === 200 ? '{"services":[]}' : "nope") };
    }),
  );
  return calls;
}

const open = async (onDone = vi.fn()) => {
  renderWithProviders(
    <BulkEditDialog ids={["github", "vercel"]} onDone={onDone} trigger={<button type="button">open bulk</button>} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "open bulk" }));
  return screen.findByRole("dialog");
};

const choose = async (dialog: HTMLElement, field: string, option: string) => {
  await userEvent.click(within(dialog).getByRole("combobox", { name: field }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
};

const apply = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: i18n.t("bulk.apply", { count: 2 }) });

afterEach(() => vi.unstubAllGlobals());

describe("BulkEditDialog", () => {
  it("sends every touched field, in the shape the API expects, and calls onDone", async () => {
    const onDone = vi.fn();
    const dialog = await open(onDone);
    const calls = interceptBulk();
    const before = Date.now();

    await choose(dialog, i18n.t("bulk.polling"), i18n.t("bulk.polling-off"));
    await choose(dialog, i18n.t("field.provider-interval"), i18n.t("bulk.cadence-set"));
    await userEvent.type(within(dialog).getByLabelText(i18n.t("bulk.cadence-minutes")), "15");
    await choose(dialog, i18n.t("field.group"), i18n.t("bulk.group-set"));
    await userEvent.type(within(dialog).getByRole("textbox", { name: i18n.t("field.group") }), "Core Infra");
    await userEvent.type(within(dialog).getByLabelText(i18n.t("bulk.add-tags")), "Paid, Critical");
    await userEvent.type(within(dialog).getByLabelText(i18n.t("bulk.remove-tags")), "legacy");
    await choose(dialog, i18n.t("action.mute"), i18n.t("mute.for-120"));

    expect(within(dialog).getByText(i18n.t("bulk.changes", { count: 7 }))).toBeTruthy();
    await userEvent.click(apply(dialog));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    const body = calls.find((call) => call.method === "PATCH")!.body;
    expect(body.ids).toEqual(["github", "vercel"]);
    expect(body.patch).toMatchObject({ enabled: false, intervalMinutes: 15, group: "core-infra" });
    const until = Date.parse(body.patch.mutedUntil);
    expect(until).toBeGreaterThanOrEqual(before + 120 * 60_000);
    expect(until).toBeLessThan(Date.now() + 120 * 60_000 + 1000);
    expect(body.addTags).toEqual(["paid", "critical"]);
    expect(body.removeTags).toEqual(["legacy"]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("maps the 'reset' choices to null: global cadence, no group, lifted mute, polling on", async () => {
    const dialog = await open();
    const calls = interceptBulk();
    await choose(dialog, i18n.t("bulk.polling"), i18n.t("bulk.polling-on"));
    await choose(dialog, i18n.t("field.provider-interval"), i18n.t("bulk.cadence-global"));
    await choose(dialog, i18n.t("field.group"), i18n.t("bulk.group-clear"));
    await choose(dialog, i18n.t("action.mute"), i18n.t("action.unmute"));
    await userEvent.click(apply(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")!.body.patch).toEqual({
      enabled: true,
      intervalMinutes: null,
      group: null,
      mutedUntil: null,
    });
  });

  it("blocks Apply while a custom cadence is out of range or a group name has no letters", async () => {
    const dialog = await open();
    await choose(dialog, i18n.t("field.provider-interval"), i18n.t("bulk.cadence-set"));
    const minutes = within(dialog).getByLabelText(i18n.t("bulk.cadence-minutes"));
    await userEvent.type(minutes, "5000");
    expect(minutes.getAttribute("aria-invalid")).toBe("true");
    expect(apply(dialog)).toHaveProperty("disabled", true);
    await userEvent.clear(minutes);
    await userEvent.type(minutes, "30");
    expect(minutes.getAttribute("aria-invalid")).toBe("false");
    expect(apply(dialog)).toHaveProperty("disabled", false);

    await choose(dialog, i18n.t("field.group"), i18n.t("bulk.group-set"));
    const group = within(dialog).getByRole("textbox", { name: i18n.t("field.group") });
    await userEvent.type(group, "!!!");
    expect(group.getAttribute("aria-invalid")).toBe("true");
    expect(apply(dialog)).toHaveProperty("disabled", true);
  });

  it("says nothing is changed until a field is touched", async () => {
    const dialog = await open();
    expect(within(dialog).getByText(i18n.t("bulk.nothing"))).toBeTruthy();
    expect(apply(dialog)).toHaveProperty("disabled", true);
  });

  it("closes without asking when pristine, and asks before throwing away typed input", async () => {
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(screen.getByRole("button", { name: "open bulk" }));
    const again = await screen.findByRole("dialog");
    await userEvent.type(within(again).getByLabelText(i18n.t("bulk.add-tags")), "x");
    await userEvent.click(within(again).getByRole("button", { name: i18n.t("action.cancel") }));
    const confirm = await screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") });
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.discard") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Reopening starts clean.
    await userEvent.click(screen.getByRole("button", { name: "open bulk" }));
    const fresh = await screen.findByRole("dialog");
    expect((within(fresh).getByLabelText(i18n.t("bulk.add-tags")) as HTMLInputElement).value).toBe("");
  });

  it("shows a failed save in the dialog, stays open and does not call onDone", async () => {
    const onDone = vi.fn();
    const dialog = await open(onDone);
    interceptBulk(500);
    await userEvent.type(within(dialog).getByLabelText(i18n.t("bulk.add-tags")), "x");
    await userEvent.click(apply(dialog));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(i18n.t("toast.failed", { error: "HTTP 500" }));
    expect(onDone).not.toHaveBeenCalled();
  });
});
