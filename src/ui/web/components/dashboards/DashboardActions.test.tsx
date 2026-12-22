import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { createHashRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { BusyProvider } from "@/hooks/useBusy.tsx";
import { ThemeProvider } from "@/hooks/useTheme.tsx";
import { DEFAULT_LAYOUT } from "../../../dashboardLayout.ts";
import { DashboardActions, dashboardCommand, freeName } from "./DashboardActions.tsx";

const t = i18n.t.bind(i18n);
const summary = (id: string, name: string, home = false) => ({ id, name, home, isDefault: true, updatedAt: "2026-10-01T00:00:00.000Z" });
const full = (id: string, name: string, home = false) => ({ ...summary(id, name, home), layout: DEFAULT_LAYOUT });

let list = [summary("default", "Overview", true), summary("il-mio-stack", "Il mio stack")];
let calls: { method: string; path: string; body: unknown }[] = [];
/** When set, every write is refused with this message. */
let refuse: string | null = null;
let providers: { id: string }[] = [];
let client: ReturnType<typeof createQueryClient>;

/** Answers by method and path, and records every write, so a test can say what was sent. */
function stub(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
      if (method !== "GET") calls.push({ method, path, body });
      const answer = (status: number, payload: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(payload) });
      if (method !== "GET" && refuse !== null) return answer(500, { error: { message: refuse } });
      if (path === "/dashboards" && method === "GET") return answer(200, list);
      if (path === "/dashboards" && method === "POST") {
        const name = (body as { name: string }).name;
        return answer(201, full("vendor-che-pago", name));
      }
      if (path === "/dashboards/restore") return answer(201, full("il-mio-stack", "Il mio stack"));
      if (method === "DELETE") {
        return answer(200, { id: "il-mio-stack", name: "Il mio stack", layout: null, position: 1, home: false });
      }
      if (path.startsWith("/dashboards/")) return answer(200, full("default", "Overview", true));
      return answer(200, { providers, pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null });
    }),
  );
}

function mount(hash = "/overview/il-mio-stack") {
  window.location.hash = `#${hash}`;
  client = createQueryClient({ retry: false });
  const router = createHashRouter([{ path: "*", element: <DashboardActions /> }]);
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <BusyProvider>
            <RouterProvider router={router} />
          </BusyProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/**
 * The list has to have answered before a command can name what it acts on: a
 * command for an id the component has not seen yet is dropped on purpose. Wait
 * for the list in the cache, not for the request — a response that lands one
 * tick later made the command race it.
 */
async function ready(): Promise<void> {
  await waitFor(() => expect(client.getQueryData(["dashboards"])).toBeDefined());
  await act(async () => {});
}

beforeEach(() => {
  list = [summary("default", "Overview", true), summary("il-mio-stack", "Il mio stack")];
  calls = [];
  refuse = null;
  providers = [];
  stub();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("freeName", () => {
  it("numbers a name that is taken, ignoring case", () => {
    expect(freeName("Ops", [summary("a", "ops"), summary("b", "Ops (2)")])).toBe("Ops (3)");
    expect(freeName("New", [summary("a", "Ops")])).toBe("New");
  });
});

describe("DashboardActions", () => {
  it("says a name is taken before asking the server, and sends nothing", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "  il MIO stack " } });
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.create.confirm") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboards.name-taken", { name: "il MIO stack" }));
    expect(screen.getByLabelText(t("dashboards.name"))).toHaveAttribute("aria-invalid", "true");
    expect(calls).toEqual([]);
  });

  it("creates an empty dashboard by default, opens it and says so", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "Vendor che pago" } });
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.create.confirm") }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview/vendor-che-pago"));
    expect(calls).toEqual([
      { method: "POST", path: "/dashboards", body: { name: "Vendor che pago", layout: { version: 1, widgets: [] } } },
    ]);
    expect(screen.getByRole("status")).toHaveTextContent(t("dashboards.done.created", { name: "Vendor che pago" }));
  });

  it("deletes after confirmation and offers Undo, which brings the same row back", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "delete", id: "il-mio-stack" }));
    expect(await screen.findByText(t("dashboards.delete.title", { name: "Il mio stack" }))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.delete.confirm") }));
    const undo = await screen.findByRole("button", { name: t("dashboards.undo") });
    expect(window.location.hash).toBe("#/overview");
    fireEvent.click(undo);
    await waitFor(() => expect(window.location.hash).toBe("#/overview/il-mio-stack"));
    expect(calls).toEqual([
      { method: "DELETE", path: "/dashboards/il-mio-stack", body: undefined },
      {
        method: "POST",
        path: "/dashboards/restore",
        body: { id: "il-mio-stack", name: "Il mio stack", layout: null, position: 1, home: false },
      },
    ]);
  });

  it("names a deleted home's successor in the confirmation", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "delete", id: "default" }));
    expect(await screen.findByText(new RegExp(t("dashboards.delete.home", { next: "Il mio stack" })))).toBeInTheDocument();
  });

  it("refuses a file that is not a dashboard export, before it is sent", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "import" }));
    const input = await screen.findByLabelText(t("dashboards.import.file"));
    const file = new File([JSON.stringify({ polling: {} })], "config.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboards.import.not-export", { file: "config.json" }));
    expect(screen.getByRole("button", { name: t("dashboards.import.confirm") })).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("previews an export: its widgets, and the numbered name it will arrive under", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "import" }));
    const input = await screen.findByLabelText(t("dashboards.import.file"));
    const exported = { format: "isitdown.dashboard", version: 1, name: "Il mio stack", layout: DEFAULT_LAYOUT };
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(exported)], "stack.json")] } });
    expect(
      await screen.findByText(t("dashboards.import.renamed", { name: "Il mio stack (2)" })),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.import.confirm") }));
    await waitFor(() => expect(calls).toEqual([{ method: "POST", path: "/dashboards/import", body: exported }]));
  });
});

describe("DashboardActions — the other paths", () => {
  const exported = (over: Record<string, unknown> = {}) => ({ format: "isitdown.dashboard", version: 1, name: "Imported", layout: { version: 1, widgets: [] }, ...over });
  const pick = async (body: string, name = "x.json") => {
    act(() => dashboardCommand({ kind: "import" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.import.file")), { target: { files: [new File([body], name)] } });
  };

  it("creates a copy of the one it was asked from, reading its layout first", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create", from: "il-mio-stack" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "Ops" } });
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(t("dashboards.start.copy", { name: "Il mio stack" })) }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.create.confirm") }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/dashboards", body: { name: "Ops", layout: DEFAULT_LAYOUT } });
  });

  it("creates from the defaults, sending no layout", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "Plain" } });
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(t("dashboards.start.default")) }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.create.confirm") }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0]?.body as { layout?: unknown }).layout).toBeUndefined();
  });

  it("shows the server's reason in the dialog when a create is refused, and clears it on typing", async () => {
    refuse = "too many";
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "Plain" } });
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.create.confirm") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("too many");
    fireEvent.change(screen.getByLabelText(t("dashboards.name")), { target: { value: "Plain 2" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("switches to the import dialog from the create one, and cancels out of it", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "create" }));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.action.import") }));
    expect(await screen.findByText(t("dashboards.import.title"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByText(t("dashboards.import.title"))).toBeNull());
  });

  it("renames, refuses a taken name, and reports the new name", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "rename", id: "il-mio-stack" }));
    const input = await screen.findByLabelText(t("dashboards.name"));
    expect(input).toHaveValue("Il mio stack");
    fireEvent.change(input, { target: { value: "overview" } });
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboards.name-taken", { name: "overview" }));
    expect(calls).toEqual([]);

    fireEvent.change(screen.getByLabelText(t("dashboards.name")), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    await waitFor(() => expect(calls).toEqual([{ method: "PATCH", path: "/dashboards/il-mio-stack", body: { name: "Renamed" } }]));
  });

  it("shows why a rename or delete was refused, and keeps the dialog", async () => {
    refuse = "locked";
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "rename", id: "il-mio-stack" }));
    fireEvent.change(await screen.findByLabelText(t("dashboards.name")), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("locked");
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByLabelText(t("dashboards.name"))).toBeNull());

    act(() => dashboardCommand({ kind: "delete", id: "il-mio-stack" }));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.delete.confirm") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("locked");
  });

  it("duplicates with a free copy name and opens the copy", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "duplicate", id: "il-mio-stack" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "POST", path: "/dashboards", body: { name: t("dashboards.copy-name", { name: "Il mio stack" }), layout: DEFAULT_LAYOUT } });
    await waitFor(() => expect(window.location.hash).toBe("#/overview/vendor-che-pago"));
    expect(screen.getByRole("status")).toHaveTextContent(t("dashboards.done.duplicated", { name: t("dashboards.copy-name", { name: "Il mio stack" }) }));
  });

  it("says a duplicate failed, and ignores a duplicate of something that is gone", async () => {
    refuse = "full";
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "duplicate", id: "nope" }));
    expect(calls).toEqual([]);
    act(() => dashboardCommand({ kind: "duplicate", id: "il-mio-stack" }));
    expect(await screen.findByText(t("dashboards.failed", { error: "full" }))).toBeInTheDocument();
  });

  it("makes a dashboard the home", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "home", id: "il-mio-stack" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { home: true } });
    expect(await screen.findByRole("status")).toHaveTextContent(t("dashboards.done.home", { name: "Overview" }));
  });

  it("says making a home failed", async () => {
    refuse = "denied";
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "home", id: "il-mio-stack" }));
    expect(await screen.findByText(t("dashboards.failed", { error: "denied" }))).toBeInTheDocument();
  });

  it("says a file that is not JSON cannot be read", async () => {
    mount();
    await ready();
    await pick("{nope", "broken.json");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboards.import.unreadable", { file: "broken.json" }));
  });

  it("names the providers an import refers to that this install does not watch", async () => {
    providers = [{ id: "github" }];
    mount();
    await ready();
    await pick(
      JSON.stringify(
        exported({
          layout: {
            version: 1,
            widgets: [
              { id: "a", type: "fleet-list", width: "full", props: { filter: { groups: [], providers: ["github", "stripe"] } } },
              { id: "b", type: "provider-timeline", width: "full", props: { provider: "aws" } },
              { id: "c", type: "provider-timeline", width: "full", props: { provider: null } },
            ],
          },
        }),
      ),
    );
    expect(await screen.findByText(t("dashboards.import.missing", { count: 2, providers: "stripe and aws" }))).toBeInTheDocument();
    expect(screen.queryByText(/dashboards.import.renamed/)).toBeNull();
  });

  it("imports and says what arrived", async () => {
    mount();
    await ready();
    await pick(JSON.stringify(exported()));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.import.confirm") }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(await screen.findByText(t("dashboards.done.imported", { name: "Overview" }))).toBeInTheDocument();
  });

  it("shows the reason an import was refused", async () => {
    refuse = "bad layout";
    mount();
    await ready();
    await pick(JSON.stringify(exported()));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.import.confirm") }));
    expect(await screen.findAllByRole("alert")).not.toHaveLength(0);
    expect(screen.getByText("bad layout")).toBeInTheDocument();
  });

  it("stops taking imports at the dashboard ceiling", async () => {
    list = Array.from({ length: 20 }, (_, i) => summary(`d${i}`, `Dash ${i}`, i === 0));
    mount();
    await ready();
    await pick(JSON.stringify(exported()));
    expect(await screen.findByText(t("dashboards.full", { max: 20 }))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("dashboards.import.confirm") })).toBeDisabled();
  });

  it("says restoring a deleted dashboard failed", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "delete", id: "il-mio-stack" }));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.delete.confirm") }));
    const undo = await screen.findByRole("button", { name: t("dashboards.undo") });
    refuse = "gone for good";
    fireEvent.click(undo);
    expect(await screen.findByText(t("dashboards.failed", { error: "gone for good" }))).toBeInTheDocument();
  });

  it("drops its notice after a few seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mount();
      await ready();
      act(() => dashboardCommand({ kind: "home", id: "il-mio-stack" }));
      expect(await screen.findByText(t("dashboards.done.home", { name: "Overview" }))).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8100);
      });
      expect(screen.queryByText(t("dashboards.done.home", { name: "Overview" }))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("sharing a layout by the clipboard — roadmap 14.11", () => {
  const shared = { format: "isitdown.dashboard", version: 1, name: "On-call", layout: { version: 1, widgets: [{ id: "a", type: "open-incidents", width: "full", props: {} }] } };
  // An own property over the prototype's getter, taken off again after each test.
  const withClipboard = (value: unknown) => Object.defineProperty(navigator, "clipboard", { value, configurable: true });
  afterEach(() => void Reflect.deleteProperty(navigator, "clipboard"));
  const paste = async (text: string) => {
    const dialog = await screen.findByRole("dialog", { name: t("dashboards.paste.title") });
    fireEvent.change(screen.getByLabelText(t("paste.label")), { target: { value: text } });
    return dialog;
  };

  it("copies the export file's content", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    withClipboard({ writeText });
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "copy-layout", id: "default" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(t("dashboards.done.copied")));
    expect(JSON.parse(writeText.mock.calls[0]![0])).toMatchObject({ name: "Overview", layout: DEFAULT_LAYOUT });
  });

  it("says so when the browser will not copy", async () => {
    withClipboard(undefined);
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "copy-layout", id: "default" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(t("paste.no-clipboard")));
  });

  it("previews, replaces the layout, and Undo returns a built-in one to built-in", async () => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "paste-layout", id: "default" }));
    await paste(JSON.stringify(shared));
    expect(screen.getByText(t("dashboards.paste.preview", { name: "On-call", count: 1, target: "Overview" }))).toBeInTheDocument();
    expect(screen.getByText(t("dashboard.widget.open-incidents.title"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.paste.confirm") }));
    fireEvent.click(await screen.findByRole("button", { name: t("dashboards.undo") }));
    await waitFor(() => expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["PUT /dashboards/default", "DELETE /dashboards/default/layout"]));
    expect((calls[0]!.body as { layout: unknown }).layout).toEqual(shared.layout);
  });

  it.each([
    ["{ nope", "paste.unreadable"],
    ['{"format":"isitdown.routing","rules":[]}', "dashboards.paste.not-export"],
  ])("refuses %s and changes nothing", async (text, key) => {
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "paste-layout", id: "default" }));
    await paste(text);
    expect(screen.getByRole("alert")).toHaveTextContent(t(key));
    expect(screen.getByRole("button", { name: t("dashboards.paste.confirm") })).toBeDisabled();
    expect(calls).toEqual([]);
  });

  it("shows why the server refused it, with the text still there", async () => {
    refuse = "widgets.0.width: geo-map cannot be third";
    mount();
    await ready();
    act(() => dashboardCommand({ kind: "paste-layout", id: "default" }));
    await paste(JSON.stringify(shared));
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.paste.confirm") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("geo-map cannot be third");
    expect(screen.getByLabelText(t("paste.label"))).toHaveValue(JSON.stringify(shared));
  });
});
