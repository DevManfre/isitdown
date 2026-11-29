import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { DescribedChannel, Recipient } from "@/lib/types.ts";
import { RecipientsDialog } from "./RecipientsDialog.tsx";

type Call = { method: string; path: string; body: any };

const channel = (id: string): DescribedChannel => ({ id, enabled: true, fields: [], locale: "", template: "" });
const CHANNELS = ["telegram", "discord", "slack", "email", "teams", "webhook", "ntfy", "matrix"].map(channel);
const name = (id: string) => i18n.t(`channel.name.${id}`);

/** Answers the recipients PUT with whatever it was sent (what the server stores), or with `fail`. */
function mount(recipients: Recipient[], fail?: string, channels: DescribedChannel[] = CHANNELS) {
  renderWithProviders(<RecipientsDialog recipients={recipients} channels={channels} />);
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ method: init?.method ?? "GET", path: String(input), body });
      if (fail !== undefined) return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: fail } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify(body ?? {}) };
    }),
  );
  return calls;
}

const open = async () => {
  await userEvent.click(screen.getByRole("button", { name: i18n.t("action.edit-recipients") }));
  return screen.findByRole("dialog", { name: i18n.t("settings.recipients") });
};
const save = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: i18n.t("action.save") });
const ann: Recipient = { id: "ann", name: "Ann", channels: ["telegram", "discord"] };

afterEach(() => vi.unstubAllGlobals());

describe("RecipientsDialog", () => {
  it("moves a channel up and down the preference order, and the ends cannot move past the edge", async () => {
    const calls = mount([ann]);
    const dialog = await open();
    expect(within(dialog).getByRole("button", { name: i18n.t("recipients.up", { channel: name("telegram") }) })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: i18n.t("recipients.down", { channel: name("discord") }) })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.up", { channel: name("discord") }) }));
    expect(within(dialog).getByText(i18n.t("recipients.preferred")).nextElementSibling).toHaveTextContent(name("discord"));
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.down", { channel: name("discord") }) }));
    expect(within(dialog).getByText(i18n.t("recipients.preferred")).nextElementSibling).toHaveTextContent(name("telegram"));
    // Back to what was stored: nothing to save.
    expect(save(dialog)).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("drops a channel, then refuses to save a recipient left with fewer than two", async () => {
    mount([ann]);
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.drop", { channel: name("discord") }) }));
    expect(within(dialog).getByText(i18n.t("recipients.problem.channels"))).toBeInTheDocument();
    expect(save(dialog)).toBeDisabled();
    // The channel that was dropped can be added back from the menu.
    await userEvent.click(within(dialog).getByRole("combobox", { name: i18n.t("recipients.add-channel") }));
    await userEvent.click(await screen.findByRole("option", { name: name("discord") }));
    expect(within(dialog).queryByText(i18n.t("recipients.problem.channels"))).toBeNull();
  });

  it("hides the add-channel menu once every channel is used", async () => {
    mount([{ id: "ann", name: "Ann", channels: CHANNELS.map((entry) => entry.id) }]);
    const dialog = await open();
    expect(within(dialog).queryByRole("combobox", { name: i18n.t("recipients.add-channel") })).toBeNull();
  });

  it("names a channel the dashboard has no label for by its id", async () => {
    mount([{ id: "ann", name: "Ann", channels: ["telegram", "carrier-pigeon"] }], undefined, [channel("telegram"), channel("carrier-pigeon")]);
    const dialog = await open();
    expect(within(dialog).getByText("carrier-pigeon")).toBeInTheDocument();
  });

  it("removes a recipient, unnamed ones included, and says so in the button label", async () => {
    mount([ann]);
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.add") }));
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.remove", { name: i18n.t("recipients.unnamed") }) }));
    expect(within(dialog).getAllByTestId("recipient")).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.remove", { name: "Ann" }) }));
    expect(within(dialog).getByText(i18n.t("recipients.empty"))).toBeInTheDocument();
  });

  it("flags a missing name on the field and blocks saving", async () => {
    mount([]);
    const dialog = await open();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.add") }));
    const field = within(dialog).getByLabelText(i18n.t("recipients.name"));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByText(i18n.t("recipients.problem.name"))).toBeInTheDocument();
    expect(field.getAttribute("aria-describedby")).toBe(within(dialog).getByText(i18n.t("recipients.problem.name")).id);
    expect(save(dialog)).toBeDisabled();
  });

  it("gives new recipients ids from their names, unique when two names collide, and keeps a stored id", async () => {
    const calls = mount([{ id: "keep-me", name: "Old", channels: ["telegram", "discord"] }]);
    const dialog = await open();
    const people: [string, string[]][] = [
      ["Zoe Unal", ["slack", "email"]],
      ["Zoe-Unal!", ["teams", "webhook"]],
      ["日本", ["ntfy", "matrix"]],
    ];
    for (const [person, pair] of people) {
      await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("recipients.add") }));
      await userEvent.type(within(dialog).getAllByLabelText(i18n.t("recipients.name")).at(-1)!, person);
      for (const channelId of pair) {
        await userEvent.click(within(dialog).getAllByRole("combobox", { name: i18n.t("recipients.add-channel") }).at(-1)!);
        await userEvent.click(await screen.findByRole("option", { name: name(channelId) }));
      }
    }
    await userEvent.click(save(dialog));
    await waitFor(() => expect(calls.some((call) => call.method === "PUT")).toBe(true));
    expect(calls.find((call) => call.method === "PUT")!.body).toEqual({
      recipients: [
        { id: "keep-me", name: "Old", channels: ["telegram", "discord"] },
        { id: "zoe-unal", name: "Zoe Unal", channels: ["slack", "email"] },
        { id: "zoe-unal-2", name: "Zoe-Unal!", channels: ["teams", "webhook"] },
        { id: "recipient", name: "日本", channels: ["ntfy", "matrix"] },
      ],
    });
  });

  it("shows the server's refusal and keeps the dialog open with the draft", async () => {
    mount([ann], "unknown channel");
    const dialog = await open();
    await userEvent.type(within(dialog).getByLabelText(i18n.t("recipients.name")), " B");
    await userEvent.click(save(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("unknown channel");
    expect(within(dialog).getByLabelText(i18n.t("recipients.name"))).toHaveValue("Ann B");
  });

  it("closes without asking when nothing changed, and asks before discarding an edit", async () => {
    mount([ann]);
    let dialog = await open();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    dialog = await open();
    await userEvent.type(within(dialog).getByLabelText(i18n.t("recipients.name")), "x");
    await userEvent.keyboard("{Escape}");
    const confirm = await screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") });
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.keep-editing") }));
    expect(screen.getByLabelText(i18n.t("recipients.name"))).toHaveValue("Annx");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(within(await screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") })).getByRole("button", { name: i18n.t("action.discard") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Reopened, the edit is gone.
    dialog = await open();
    expect(within(dialog).getByLabelText(i18n.t("recipients.name"))).toHaveValue("Ann");
  });
});
