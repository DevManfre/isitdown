import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { idleParts, readRules, rulesToJson } from "@/lib/routingShare.ts";
import type { RoutingRule } from "@/lib/types.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { RoutingRulesDialog } from "./RoutingRulesDialog.tsx";

const t = i18n.t.bind(i18n);
afterEach(() => vi.unstubAllGlobals());

const before: RoutingRule[] = [{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["telegram"] }];
const onCall = readFileSync("examples/routing/on-call.json", "utf8");
const channel = (id: string, enabled: boolean) => ({ id, enabled, fields: [], locale: "", template: "" });

async function openPaste(refusal?: string) {
  renderWithProviders(
    <RoutingRulesDialog
      routing={{ rules: before, invalidRules: 0 }}
      channels={[channel("telegram", true), channel("pagerduty", true), channel("slack", false)]}
      services={[{ id: "github", name: "GitHub" }]}
    />,
  );
  const sent: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_path: string, init?: RequestInit) => {
    if (init?.method === "PUT") sent.push((JSON.parse(String(init.body)) as { rules: unknown }).rules);
    const body = refusal === undefined ? { rules: [], invalidRules: 0 } : { error: { message: refusal } };
    return { ok: refusal === undefined, status: refusal === undefined ? 200 : 400, text: async () => JSON.stringify(body) };
  }));
  await userEvent.click(screen.getByRole("button", { name: t("action.edit-rules") }));
  await userEvent.click(await screen.findByRole("button", { name: t("routing.paste") }));
  const dialog = await screen.findByRole("dialog", { name: t("routing.paste.title") });
  const type = (text: string) => fireEvent.change(within(dialog).getByLabelText(t("paste.label")), { target: { value: text } });
  const confirm = within(dialog).getByRole("button", { name: t("routing.paste.confirm") });
  return { dialog, sent, type, confirm };
}

describe("sharing routing rules as JSON", () => {
  it("reads back exactly what it wrote", () => {
    const rules = (JSON.parse(onCall) as { rules: RoutingRule[] }).rules;
    expect(readRules(rulesToJson("On-call", rules))).toEqual({ ok: true, value: { name: "On-call", rules } });
  });

  it.each([
    ["{", { ok: false, reason: "unreadable" }],
    ["null", { ok: false, reason: "not-rules" }],
    ['{"format":"isitdown.dashboard","rules":[]}', { ok: false, reason: "not-rules" }],
    [rulesToJson("x", [before[0]!, { ...before[0]!, minSeverity: "loud" as never }]), { ok: false, reason: "rule", position: 2 }],
    ['{"format":"isitdown.routing","rules":[null]}', { ok: false, reason: "rule", position: 1 }],
  ])("refuses %s", (text, expected) => {
    expect(readRules(text)).toEqual(expected);
  });

  it("finds what will do nothing here", () => {
    const rule = (provider: string, channels: string[]): RoutingRule => ({ ...before[0]!, provider, channels });
    expect(
      idleParts(
        [rule("tag:critical", ["slack"]), rule("group:infra", ["telegram"]), rule("github#api", ["*"]), rule("gone", ["slack"])],
        [channel("slack", false), channel("telegram", true)],
        [{ id: "github", group: "infra", tags: [] }],
      ),
    ).toEqual({ channelsOff: ["slack"], unmatched: ["tag:critical", "gone"] });
  });

  it("previews, replaces the list, and puts the old one back on Undo", async () => {
    const { dialog, sent, type, confirm } = await openPaste();
    expect(confirm).toBeDisabled();
    type(onCall);
    expect(within(dialog).getByText(t("routing.paste.preview", { name: "On-call", count: 4, current: 1 }))).toBeInTheDocument();
    expect(within(dialog).getByText(t("routing.paste.channels-off", { channels: "Slack" }))).toBeInTheDocument();
    await userEvent.click(confirm);
    expect(await screen.findByText(t("routing.paste.done", { count: 4 }))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: t("action.undo") }));
    await waitFor(() => expect(sent).toEqual([(JSON.parse(onCall) as { rules: unknown }).rules, before]));
  });

  it("announces a file that is not rules and will not apply it", async () => {
    const { dialog, type, confirm } = await openPaste();
    type("{ nope");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(t("paste.unreadable"));
    expect(within(dialog).getByLabelText(t("paste.label"))).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toBeDisabled();
  });

  it("shows the server's reason and keeps the text", async () => {
    const { dialog, type, confirm } = await openPaste("unknown channel: pager");
    type(onCall);
    await userEvent.click(confirm);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("unknown channel: pager");
    expect(within(dialog).getByLabelText(t("paste.label"))).toHaveValue(onCall);
  });

  it("asks before dropping pasted text", async () => {
    const { dialog, type } = await openPaste();
    type(onCall);
    await userEvent.click(within(dialog).getByRole("button", { name: t("action.cancel") }));
    await userEvent.click(await screen.findByRole("button", { name: t("action.discard") }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: t("routing.paste.title") })).toBeNull());
  });

  it("names a target nothing here matches instead of an empty control", async () => {
    const rules = [{ ...before[0]!, provider: "tag:critical" }];
    renderWithProviders(
      <RoutingRulesDialog routing={{ rules, invalidRules: 0 }} channels={[channel("telegram", true)]} services={[{ id: "github", name: "GitHub" }]} />,
    );
    await userEvent.click(screen.getByRole("button", { name: t("action.edit-rules") }));
    expect(await screen.findByRole("combobox", { name: t("routing.column.provider") })).toHaveTextContent(t("routing.provider.tag", { tag: "critical" }));
  });
});
