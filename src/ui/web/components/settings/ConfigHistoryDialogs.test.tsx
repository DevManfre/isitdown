import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { HistoryDialog } from "./HistoryDialog.tsx";
import { SnapshotsDialog } from "./SnapshotsDialog.tsx";

type Call = { path: string; method: string; body?: unknown };

/** Answers the routes these dialogs use, recording every call; everything else falls through to the harness. */
function serve(answers: Record<string, unknown | (() => unknown)>): Call[] {
  const calls: Call[] = [];
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const key = `${method} ${path}`;
      if (!Object.hasOwn(answers, key)) return base(input, init);
      calls.push({ path, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      const answer = answers[key];
      const body = typeof answer === "function" ? (answer as () => unknown)() : answer;
      return { ok: true, status: body === undefined ? 204 : 200, text: async () => (body === undefined ? "" : JSON.stringify(body)) };
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const diff = {
  services: { added: ["vercel"], removed: [], changed: [] },
  settings: [],
  channels: [],
  routing: null,
  recipients: null,
  empty: false,
};

describe("SnapshotsDialog (roadmap 5.8)", () => {
  it("says there are none, saves one by name, and lists it", async () => {
    let snapshots: unknown[] = [];
    renderWithProviders(<SnapshotsDialog />);
    const calls = serve({
      "GET /config/snapshots": () => ({ snapshots }),
      "POST /config/snapshots": () => {
        snapshots = [{ id: 1, name: "before-the-migration", createdAt: new Date().toISOString(), services: 3 }];
        return snapshots[0];
      },
    });

    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.snapshots.open") }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(i18n.t("config.snapshots.empty"))).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText(i18n.t("config.snapshots.name")), "before-the-migration");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("config.snapshots.save") }));

    expect(await within(dialog).findByText("before-the-migration")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "before-the-migration" });
  });

  it("shows what a restore would change and only restores on confirmation", async () => {
    const snapshots = [{ id: 7, name: "baseline", createdAt: new Date().toISOString(), services: 2 }];
    renderWithProviders(<SnapshotsDialog />);
    const calls = serve({
      "GET /config/snapshots": { snapshots },
      "GET /config/snapshots/7/preview": diff,
      "POST /config/snapshots/7/restore": {
        report: { added: ["vercel"], updated: [], removed: [], channels: [], routingRules: 0, settings: [] },
        safety: { id: 8, name: "Before restoring baseline 2026-11-06T12:00:00Z", createdAt: "", services: 1 },
      },
    });

    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.snapshots.open") }));
    const list = await screen.findByRole("dialog");
    await userEvent.click(await within(list).findByRole("button", { name: i18n.t("action.restore") }));

    const review = (await screen.findAllByRole("dialog")).at(-1) as HTMLElement;
    expect(await within(review).findByTestId("config-diff")).toBeInTheDocument();
    expect(within(review).getByText("vercel")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await userEvent.click(within(review).getByRole("button", { name: i18n.t("config.snapshots.restore.confirm") }));
    await waitFor(() => expect(calls.some((c) => c.path === "/config/snapshots/7/restore")).toBe(true));
    // The way back is named in the result.
    expect(await screen.findByText(/Before restoring baseline/)).toBeInTheDocument();
  });
});

describe("HistoryDialog (roadmap 5.7)", () => {
  const entry = {
    id: 4,
    at: "2026-11-06T10:00:00.000Z",
    actor: "alice",
    method: "PATCH",
    route: "/config/settings",
    kind: "setting",
    target: "settings",
    field: "intervalMinutes",
    before: 3,
    after: 7,
    revertible: true,
  };

  it("says nothing was recorded yet", async () => {
    renderWithProviders(<HistoryDialog />);
    serve({ "GET /config/history?limit=200": { entries: [] } });
    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.history.open") }));
    expect(await screen.findByText(i18n.t("config.history.empty"))).toBeInTheDocument();
  });

  it("lists who changed what, writes the old value back on request, and offers no restore for a credential", async () => {
    renderWithProviders(<HistoryDialog />);
    const calls = serve({
      "GET /config/history?limit=200": {
        entries: [
          entry,
          { ...entry, id: 5, kind: "credential", target: "telegram", field: "botToken", before: null, after: "set", revertible: false },
        ],
      },
      "POST /config/history/4/revert": { reverted: entry },
    });

    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.history.open") }));
    const dialog = await screen.findByRole("dialog");

    expect(await within(dialog).findByText("3 → 7")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/alice/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(i18n.t("config.history.credential-set"))).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: /Restore the previous value/ })).toHaveLength(1);

    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("config.history.restore-label", { target: "settings", field: "intervalMinutes" }) }));
    await waitFor(() => expect(calls.some((c) => c.path === "/config/history/4/revert")).toBe(true));
    expect(await within(dialog).findByText(i18n.t("config.history.restored"))).toBeInTheDocument();
  });
});

/** Like `serve`, but the keys in `failing` answer HTTP 400 with the given message. */
function serveWithFailures(answers: Record<string, unknown>, failing: Record<string, string>): Call[] {
  const calls: Call[] = [];
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const key = `${method} ${path}`;
      if (Object.hasOwn(failing, key)) {
        calls.push({ path, method });
        return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: failing[key] } }) };
      }
      if (!Object.hasOwn(answers, key)) return base(input, init);
      calls.push({ path, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return { ok: true, status: answers[key] === undefined ? 204 : 200, text: async () => JSON.stringify(answers[key]) };
    }),
  );
  return calls;
}

/** Every request stays on the wire, so the loading state is what shows. */
const hang = (): void => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
};

describe("SnapshotsDialog: failures, deletion and the rest of the states", () => {
  const baseline = { id: 7, name: "baseline", createdAt: new Date().toISOString(), services: 2 };
  const openList = async () => {
    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.snapshots.open") }));
    return screen.findByRole("dialog");
  };

  it("shows the loading line before the list arrives", async () => {
    renderWithProviders(<SnapshotsDialog />);
    hang();
    const dialog = await openList();
    expect(within(dialog).getByRole("status")).toHaveTextContent(i18n.t("config.snapshots.loading"));
    expect(within(dialog).queryByText(i18n.t("config.snapshots.empty"))).toBeNull();
  });

  it("does not submit a blank name", async () => {
    renderWithProviders(<SnapshotsDialog />);
    const calls = serve({ "GET /config/snapshots": { snapshots: [] }, "POST /config/snapshots": {} });
    const dialog = await openList();
    await within(dialog).findByText(i18n.t("config.snapshots.empty"));
    await userEvent.type(within(dialog).getByLabelText(i18n.t("config.snapshots.name")), "   ");
    expect(within(dialog).getByRole("button", { name: i18n.t("config.snapshots.save") })).toBeDisabled();
    await userEvent.keyboard("{Enter}");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("says so when a snapshot cannot be saved", async () => {
    renderWithProviders(<SnapshotsDialog />);
    serveWithFailures({ "GET /config/snapshots": { snapshots: [] } }, { "POST /config/snapshots": "name already used" });
    const dialog = await openList();
    await userEvent.type(await within(dialog).findByLabelText(i18n.t("config.snapshots.name")), "dup");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("config.snapshots.save") }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("name already used");
    // What was typed is kept so the name can be fixed rather than retyped.
    expect(within(dialog).getByLabelText(i18n.t("config.snapshots.name"))).toHaveValue("dup");
  });

  it("deletes a snapshot and confirms it, and reports one that could not be deleted", async () => {
    renderWithProviders(<SnapshotsDialog />);
    const calls = serveWithFailures(
      { "GET /config/snapshots": { snapshots: [baseline] }, "DELETE /config/snapshots/7": undefined },
      {},
    );
    const dialog = await openList();
    await userEvent.click(await within(dialog).findByRole("button", { name: i18n.t("config.snapshots.delete-label", { name: "baseline" }) }));
    expect(await within(dialog).findByRole("status")).toHaveTextContent(i18n.t("config.snapshots.deleted"));
    expect(calls.some((call) => call.method === "DELETE" && call.path === "/config/snapshots/7")).toBe(true);
  });

  it("reports a failed delete as an alert", async () => {
    renderWithProviders(<SnapshotsDialog />);
    serveWithFailures({ "GET /config/snapshots": { snapshots: [baseline] } }, { "DELETE /config/snapshots/7": "in use" });
    const dialog = await openList();
    await userEvent.click(await within(dialog).findByRole("button", { name: i18n.t("config.snapshots.delete-label", { name: "baseline" }) }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("in use");
  });

  it("shows why a restore cannot be previewed and leaves the confirm button off", async () => {
    renderWithProviders(<SnapshotsDialog />);
    serveWithFailures({ "GET /config/snapshots": { snapshots: [baseline] } }, { "GET /config/snapshots/7/preview": "snapshot is corrupt" });
    const list = await openList();
    await userEvent.click(await within(list).findByRole("button", { name: i18n.t("action.restore") }));
    const review = (await screen.findAllByRole("dialog")).at(-1) as HTMLElement;
    expect(await within(review).findByText("snapshot is corrupt")).toBeInTheDocument();
    expect(within(review).getByRole("button", { name: i18n.t("config.snapshots.restore.confirm") })).toBeDisabled();
  });

  it("cancelling the review restores nothing", async () => {
    renderWithProviders(<SnapshotsDialog />);
    const calls = serve({ "GET /config/snapshots": { snapshots: [baseline] }, "GET /config/snapshots/7/preview": diff, "POST /config/snapshots/7/restore": {} });
    const list = await openList();
    await userEvent.click(await within(list).findByRole("button", { name: i18n.t("action.restore") }));
    const review = (await screen.findAllByRole("dialog")).at(-1) as HTMLElement;
    await within(review).findByTestId("config-diff");
    await userEvent.click(within(review).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("reports a restore the server refused, and closes the review", async () => {
    renderWithProviders(<SnapshotsDialog />);
    serveWithFailures(
      { "GET /config/snapshots": { snapshots: [baseline] }, "GET /config/snapshots/7/preview": diff },
      { "POST /config/snapshots/7/restore": "schema moved on" },
    );
    const list = await openList();
    await userEvent.click(await within(list).findByRole("button", { name: i18n.t("action.restore") }));
    const review = (await screen.findAllByRole("dialog")).at(-1) as HTMLElement;
    await within(review).findByTestId("config-diff");
    await userEvent.click(within(review).getByRole("button", { name: i18n.t("config.snapshots.restore.confirm") }));
    expect(await within(list).findByRole("alert")).toHaveTextContent("schema moved on");
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
  });

  it("drops its notice when the dialog is closed and reopened", async () => {
    renderWithProviders(<SnapshotsDialog />);
    serveWithFailures({ "GET /config/snapshots": { snapshots: [baseline] } }, { "DELETE /config/snapshots/7": "in use" });
    let dialog = await openList();
    await userEvent.click(await within(dialog).findByRole("button", { name: i18n.t("config.snapshots.delete-label", { name: "baseline" }) }));
    await within(dialog).findByRole("alert");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await openList();
    await within(dialog).findByText("baseline");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});

describe("HistoryDialog: every kind of entry and failure", () => {
  const entry = {
    id: 4,
    at: "2026-11-06T10:00:00.000Z",
    actor: "alice",
    method: "PATCH",
    route: "/config/services/github",
    kind: "service",
    target: "github",
    field: "*",
    before: null,
    after: { id: "github" },
    revertible: true,
  };
  const openHistory = async () => {
    await userEvent.click(screen.getByRole("button", { name: i18n.t("config.history.open") }));
    return screen.findByRole("dialog");
  };

  it("shows the loading line first", async () => {
    renderWithProviders(<HistoryDialog />);
    hang();
    const dialog = await openHistory();
    expect(within(dialog).getByRole("status")).toHaveTextContent(i18n.t("config.history.loading"));
  });

  it("describes a provider added or removed as a whole, and a cleared credential, without a field name", async () => {
    renderWithProviders(<HistoryDialog />);
    serve({
      "GET /config/history?limit=200": {
        entries: [
          entry,
          { ...entry, id: 5, target: "vercel", before: { id: "vercel" }, after: null },
          { ...entry, id: 6, kind: "credential", target: "telegram", field: "botToken", before: "set", after: "cleared", revertible: false },
        ],
      },
    });
    const dialog = await openHistory();
    expect(await within(dialog).findByText(i18n.t("config.history.service-added"))).toBeInTheDocument();
    expect(within(dialog).getByText(i18n.t("config.history.service-removed"))).toBeInTheDocument();
    expect(within(dialog).getByText(i18n.t("config.history.credential-cleared"))).toBeInTheDocument();
    // No " · field" suffix for a whole-provider or credential entry.
    expect(within(dialog).queryByText(/· botToken/)).toBeNull();
    expect(within(dialog).queryByText(/· \*/)).toBeNull();
    // A whole-provider restore is labelled with no field at all.
    expect(within(dialog).getByRole("button", { name: i18n.t("config.history.restore-label", { target: "github", field: "" }).trim() })).toBeInTheDocument();
  });

  it("reports a restore the server refused", async () => {
    renderWithProviders(<HistoryDialog />);
    serveWithFailures({ "GET /config/history?limit=200": { entries: [entry] } }, { "POST /config/history/4/revert": "already changed again" });
    const dialog = await openHistory();
    await userEvent.click(await within(dialog).findByRole("button", { name: /Restore the previous value/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("already changed again");
  });

  it("clears its notice when closed and reopened", async () => {
    renderWithProviders(<HistoryDialog />);
    serveWithFailures({ "GET /config/history?limit=200": { entries: [entry] } }, { "POST /config/history/4/revert": "nope" });
    let dialog = await openHistory();
    await userEvent.click(await within(dialog).findByRole("button", { name: /Restore the previous value/ }));
    await within(dialog).findByRole("alert");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await openHistory();
    await within(dialog).findByText("github");
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});
