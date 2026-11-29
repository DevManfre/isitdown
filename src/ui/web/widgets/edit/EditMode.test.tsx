import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { Overview } from "@/views/Overview.tsx";
import { DashboardMenu } from "@/components/dashboards/DashboardMenu.tsx";
import { type DashboardLayout } from "../../../dashboardLayout.ts";

/**
 * The five-widget layout these cases exercise the editor on — the Overview's
 * default before the calm redesign moved the rings out of it. Kept here so
 * the editor's mechanics are tested on a fixed layout, whatever the default
 * becomes.
 */
const FIVE: DashboardLayout = {
  version: 1,
  widgets: [
    { id: "rings", type: "fleet-rings", width: "full", props: { filter: { groups: [], providers: [] } } },
    { id: "map", type: "geo-map", width: "full", props: {} },
    { id: "shared", type: "shared-failure", width: "full", props: {} },
    { id: "stack", type: "stack-band", width: "full", props: { filter: { groups: [], providers: [] } } },
    { id: "fleet", type: "fleet-list", width: "full", props: { filter: { groups: [], providers: [] } } },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const status = {
  providers: [
    providerFixture({ id: "github", name: "GitHub" }),
    providerFixture({ id: "aws", name: "AWS" }),
    providerFixture({ id: "stripe", name: "Stripe" }),
  ],
  groups: [{ id: "cloud", providers: ["aws"], status: "operational", affected: [] }],
  pollIntervalMinutes: 5,
  lastPollAt: null,
  nextPollAt: null,
};
const history = { aggregateUptime: 99.5, months: [], providers: [] };
const dashboard = (layout: DashboardLayout = FIVE, updatedAt = "2026-10-22T10:00:00.000Z") => ({
  id: "default",
  name: "Overview",
  layout,
  isDefault: layout === FIVE,
  updatedAt,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/**
 * The harness answers every request from fixtures by path alone; a save is a
 * PUT and a reset a DELETE on the same path, so those are answered here and
 * everything else falls through to the harness.
 */
function stubWrites(answer: (call: Call) => { status: number; body: unknown }): Call[] {
  const calls: Call[] = [];
  const reads = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET") return reads(input, init);
      const call = { method, path: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) };
      calls.push(call);
      const { status: code, body } = answer(call);
      return { ok: code < 400, status: code, text: async () => JSON.stringify(body) };
    }),
  );
  return calls;
}

const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values);
const name = (type: string) => t(`dashboard.widget.${type}.title`);

/** The header's "···" menu beside the view, as the shell mounts them: Customise lives there now. */
const withMenu = (
  <>
    <DashboardMenu />
    <Overview />
  </>
);

const menuTrigger = () => screen.getByRole("button", { name: t("dashboards.menu", { name: "Overview" }) });

async function openEditor(layout?: DashboardLayout) {
  renderWithProviders(withMenu, { status, history, dashboard: dashboard(layout) }, "/");
  await userEvent.click(await screen.findByRole("button", { name: t("dashboards.menu", { name: "Overview" }) }));
  const item = await screen.findByRole("menuitem", { name: t("dashboard.customise") });
  await waitFor(() => expect(item).not.toHaveAttribute("aria-disabled"));
  await userEvent.click(item);
  const list = await screen.findByRole("list", { name: t("dashboard.edit.list-label") });
  await screen.findAllByRole("button", { name: new RegExp(`^${t("dashboard.move", { widget: "" })}`) });
  return list;
}

const order = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((cell) => cell.getAttribute("data-widget"));

describe("Overview edit mode", () => {
  it("opens on Customise, behind ?edit=1, with a toolbar on every widget and the hero marked fixed", async () => {
    const list = await openEditor();
    expect(window.location.hash).toContain("edit=1");
    expect(order(list)).toEqual(["fleet-rings", "geo-map", "shared-failure", "stack-band", "fleet-list"]);
    for (const type of ["fleet-rings", "geo-map", "fleet-list"]) {
      expect(screen.getByRole("button", { name: t("dashboard.remove", { widget: name(type) }) })).toBeInTheDocument();
    }
    expect(screen.getByText(t("dashboard.hero-fixed"))).toBeInTheDocument();
  });

  it("explains a widget with nothing to draw today instead of hiding it", async () => {
    const list = await openEditor();
    const shared = within(list).getAllByRole("listitem")[2]!;
    expect(within(shared).getByText(t("dashboard.widget.shared-failure.idle"))).toBeInTheDocument();
  });

  it("moves a widget with the arrow keys on its grip, announces it and keeps focus on it", async () => {
    const list = await openEditor();
    const grip = screen.getByRole("button", { name: t("dashboard.move", { widget: name("geo-map") }) });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    expect(order(list).slice(0, 2)).toEqual(["geo-map", "fleet-rings"]);
    expect(screen.getByText(t("dashboard.announce.moved", { widget: name("geo-map"), position: 1, total: 5 }))).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: t("dashboard.move", { widget: name("geo-map") }) }),
      ),
    );
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(order(list).at(-1)).toBe("geo-map");
  });

  it("offers only the widths a widget can take", async () => {
    await openEditor();
    const map = screen.getAllByRole("radiogroup", { name: t("dashboard.width.label") })[1]!;
    expect(within(map).getByRole("radio", { name: t("dashboard.width.third") })).toBeDisabled();
    fireEvent.click(within(map).getByRole("radio", { name: t("dashboard.width.half") }));
    expect(within(map).getByRole("radio", { name: t("dashboard.width.half") })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(t("dashboard.bar.dirty"))).toBeInTheDocument();
  });

  it("filters a fleet widget by group and says so in its toolbar", async () => {
    await openEditor();
    const filterButton = screen.getByRole("button", { name: t("dashboard.filter.button", { widget: name("fleet-list") }) });
    fireEvent.click(filterButton);
    expect(filterButton).toHaveAttribute("aria-expanded", "true");
    const groups = screen.getByRole("toolbar", { name: t("dashboard.filter.groups") });
    fireEvent.click(within(groups).getByRole("button", { name: "cloud" }));
    expect(screen.getByText(t("dashboard.announce.filter", { widget: name("fleet-list"), filter: "cloud" }))).toBeInTheDocument();
  });

  it("strikes a filtered provider the fleet no longer has, and drops it on one press", async () => {
    const orphan: DashboardLayout = {
      version: 1,
      widgets: [{ id: "f", type: "fleet-list", width: "full", props: { filter: { groups: [], providers: ["heroku"] } } }],
    };
    await openEditor(orphan);
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.filter.button", { widget: name("fleet-list") }) }));
    const providers = screen.getByRole("toolbar", { name: t("dashboard.filter.providers") });
    const removed = within(providers).getByRole("button", { name: t("dashboard.filter.removed", { name: "heroku" }) });
    expect(removed.className).toContain("line-through");
    fireEvent.click(removed);
    expect(within(providers).queryByRole("button", { name: t("dashboard.filter.removed", { name: "heroku" }) })).toBeNull();
  });

  it("adds a widget from the catalogue at the end and hands it focus", async () => {
    const list = await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.add") }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: new RegExp(name("stack-band")) }));
    await waitFor(() => expect(order(list)).toHaveLength(6));
    expect(order(list).at(-1)).toBe("stack-band");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-grip")).toBe("stack-band-1"));
  });

  it("previews each catalogue widget as it draws today, once its card is in view", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly report: IntersectionObserverCallback) {}
        observe(target: Element) {
          this.report([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
        }
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly report: ResizeObserverCallback) {}
        observe(target: Element) {
          this.report([{ target, contentRect: { width: 480 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.add") }));
    const sheet = await screen.findByRole("dialog");

    const card = within(sheet).getByRole("button", { name: new RegExp(name("fleet-list")) }).closest("li")!;
    const preview = card.querySelector<HTMLElement>("[data-slot=catalog-preview]")!;
    // The real widget, on the fleet's own data — not a picture of one.
    expect(await within(preview).findByText("GitHub")).toBeInTheDocument();
    expect(preview).toHaveAttribute("aria-hidden", "true");
    // Nothing inside the preview can take focus away from the card's button.
    expect(preview.hasAttribute("inert")).toBe(true);
  });

  it("asks before throwing a dirty draft away, and leaves edit mode once told to", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    const dialog = await screen.findByRole("dialog", { name: t("dashboard.discard.title") });
    fireEvent.click(within(dialog).getByRole("button", { name: t("dashboard.discard.confirm") }));
    await waitFor(() => expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull());
    expect(window.location.hash).not.toContain("edit=1");
  });

  it("leaves at once on Cancel when nothing changed", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("saves the draft against the version it started from, then confirms", async () => {
    await openEditor();
    const calls = stubWrites((call) => ({
      status: 200,
      body: dashboard((call.body as { layout: DashboardLayout }).layout, "2026-10-22T11:00:00.000Z"),
    }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    await waitFor(() => expect(screen.getByText(t("dashboard.saved"))).toBeInTheDocument());
    expect(calls[0]?.method).toBe("PUT");
    expect(calls[0]?.body).toMatchObject({ updatedAt: "2026-10-22T10:00:00.000Z" });
    expect((calls[0]!.body as { layout: DashboardLayout }).layout.widgets.map((w) => w.type)).not.toContain("geo-map");
    await waitFor(() => expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull());
  });

  it("keeps the draft and says why when a save fails", async () => {
    await openEditor();
    stubWrites(() => ({ status: 500, body: { error: { message: "disk full" } } }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboard.save-failed", { error: "disk full" }));
    expect(screen.getByRole("list", { name: t("dashboard.edit.list-label") })).toBeInTheDocument();
  });

  it("offers both copies when someone else saved first, and loads theirs on request", async () => {
    const list = await openEditor();
    const theirs: DashboardLayout = { version: 1, widgets: [FIVE.widgets[4]!] };
    stubWrites(() => ({
      status: 409,
      body: { error: { message: "saved elsewhere" }, current: dashboard(theirs, "2026-10-22T10:30:00.000Z") },
    }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
    const banner = await screen.findByRole("alert");
    expect(within(banner).getByRole("button", { name: t("dashboard.conflict.mine") })).toBeInTheDocument();
    fireEvent.click(within(banner).getByRole("button", { name: t("dashboard.conflict.theirs") }));
    // The cells theirs does not have leave through their exit animation.
    await waitFor(() => expect(order(list)).toEqual(["fleet-list"]));
    expect(screen.getByText(t("dashboard.bar.clean"))).toBeInTheDocument();
  });

  it("resets to the default only after confirming", async () => {
    const custom: DashboardLayout = { version: 1, widgets: [FIVE.widgets[4]!] };
    await openEditor(custom);
    const calls = stubWrites(() => ({ status: 200, body: dashboard() }));
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.reset") }));
    const dialog = await screen.findByRole("dialog", { name: t("dashboard.reset.title") });
    expect(calls).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: t("dashboard.reset.confirm") }));
    await waitFor(() => expect(calls[0]?.method).toBe("DELETE"));
    await waitFor(() => expect(screen.getByText(t("dashboard.reset-done"))).toBeInTheDocument());
  });

  it("guards leaving the Overview with unsaved changes", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.history-90d") }));
    const dialog = await screen.findByRole("dialog", { name: t("dashboard.leave.title") });
    fireEvent.click(within(dialog).getByRole("button", { name: t("dashboard.leave.stay") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("list", { name: t("dashboard.edit.list-label") })).toBeInTheDocument();
  });

  it("leaves the Overview, draft and all, once the operator confirms leaving", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
    fireEvent.click(screen.getByRole("button", { name: t("action.history-90d") }));
    const dialog = await screen.findByRole("dialog", { name: t("dashboard.leave.title") });
    fireEvent.click(within(dialog).getByRole("button", { name: t("dashboard.leave.confirm") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull());
  });

  it("hands focus to the first widget on the way in, back to the menu it came from on the way out, and says it is editing", async () => {
    await openEditor();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: t("dashboard.move", { widget: name("fleet-rings") }) }),
      ),
    );
    expect(await screen.findByText(t("dashboard.edit.entered", { count: 5 }))).toBeInTheDocument();
    expect(screen.getByRole("region", { name: t("dashboard.bar.label") })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("action.cancel") }));
    await waitFor(() => expect(document.activeElement).toBe(menuTrigger()));
  });

  it("starts a draft from the saved layout, never from the placeholder shown while it loads", async () => {
    const custom: DashboardLayout = { version: 1, widgets: [FIVE.widgets[4]!, FIVE.widgets[0]!] };
    let answer: (value: unknown) => void = () => {};
    const late = new Promise((resolve) => {
      answer = resolve;
    });
    // A bookmarked ?edit=1, landing before the layout does.
    renderWithProviders(<Overview />, { status, history, dashboard: () => late }, "/", "/?edit=1");
    await screen.findByText(t("overview.title.all-operational"));
    expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull();
    answer(dashboard(custom));
    const list = await screen.findByRole("list", { name: t("dashboard.edit.list-label") });
    expect(order(list)).toEqual(["fleet-list", "fleet-rings"]);
    // Loaded straight into edit mode: no control vanished, so focus stays put.
    await screen.findAllByRole("button", { name: new RegExp(`^${t("dashboard.move", { widget: "" })}`) });
    expect(document.activeElement).toBe(document.body);
  });

  it("says so when the layout cannot be loaded, offers a retry, and does not offer to customise", async () => {
    renderWithProviders(<Overview />, { status, history, errors: { dashboard: 500 } }, "/");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboard.load-failed", { error: "HTTP 500" }));
    expect(screen.getByRole("button", { name: t("action.retry") })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("dashboard.customise") })).toBeNull();
    // The Overview still draws, from the default layout.
    expect(screen.getAllByText("GitHub").length).toBeGreaterThan(0);
  });

  // Roadmap 4.2: a bookmark to a named dashboard deleted since.
  it("says a dashboard no longer exists, draws none of its widgets, and offers home", async () => {
    renderWithProviders(<Overview />, { status, history, errors: { dashboard: 404 } }, "/overview/:dashboardId", "/overview/gone");
    expect(await screen.findByText(t("dashboards.missing.title"))).toBeInTheDocument();
    expect(screen.getByText(t("dashboards.missing.body", { id: "gone" }))).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: t("dashboard.customise") })).toBeNull();
    expect(document.querySelectorAll("[data-slot=widget-cell]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: t("dashboards.missing.open-home") }));
    await waitFor(() => expect(window.location.hash).toBe("#/overview"));
  });

  it("opens the dashboard the address names, not home", async () => {
    const named: DashboardLayout = { version: 1, widgets: [] };
    renderWithProviders(
      <Overview />,
      {
        status,
        history,
        dashboard: (path: string) =>
          path === "/dashboards/ops"
            ? { id: "ops", name: "Ops", layout: named, isDefault: false, home: false, updatedAt: "2026-10-01T00:00:00.000Z" }
            : undefined,
      },
      "/overview/:dashboardId",
      "/overview/ops",
    );
    expect(await screen.findByText(t("dashboard.empty.title"))).toBeInTheDocument();
  });

  it("points a provider tile at one provider, or back at the worst of the fleet", async () => {
    const tile: DashboardLayout = {
      version: 1,
      widgets: [{ id: "tile", type: "provider-tile", width: "half", props: { provider: null } }],
    };
    await openEditor(tile);
    expect(screen.getAllByText(t("dashboard.provider.worst")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: t("dashboard.provider.button", { widget: name("provider-tile") }) }));
    const picker = screen.getByRole("radiogroup", { name: t("dashboard.provider.label") });
    fireEvent.click(within(picker).getByRole("radio", { name: "AWS" }));
    expect(screen.getByText(t("dashboard.announce.provider", { widget: name("provider-tile"), provider: "AWS" }))).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("radio", { name: t("dashboard.provider.worst") }));
    expect(within(picker).getByRole("radio", { name: t("dashboard.provider.worst") })).toHaveAttribute("aria-checked", "true");
  });

  describe("the rest of the editor", () => {
    const grip = (type: string) => screen.getByRole("button", { name: t("dashboard.move", { widget: name(type) }) });

    it("moves a widget by key — down, right, left, to the start — and ignores any other key", async () => {
      const list = await openEditor();
      fireEvent.keyDown(grip("fleet-rings"), { key: "ArrowDown" });
      expect(order(list).slice(0, 2)).toEqual(["geo-map", "fleet-rings"]);
      fireEvent.keyDown(grip("fleet-rings"), { key: "ArrowRight" });
      expect(order(list).slice(1, 3)).toEqual(["shared-failure", "fleet-rings"]);
      fireEvent.keyDown(grip("fleet-rings"), { key: "ArrowLeft" });
      expect(order(list).slice(1, 3)).toEqual(["fleet-rings", "shared-failure"]);
      fireEvent.keyDown(grip("fleet-rings"), { key: "Home" });
      expect(order(list)[0]).toBe("fleet-rings");
      const before = order(list);
      fireEvent.keyDown(grip("geo-map"), { key: "x" });
      expect(order(list)).toEqual(before);
    });

    it("moves a widget with the up and down buttons, which stop at the ends", async () => {
      const list = await openEditor();
      expect(screen.getByRole("button", { name: t("dashboard.move-up", { widget: name("fleet-rings") }) })).toBeDisabled();
      expect(screen.getByRole("button", { name: t("dashboard.move-down", { widget: name("fleet-list") }) })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.move-down", { widget: name("fleet-rings") }) }));
      expect(order(list).slice(0, 2)).toEqual(["geo-map", "fleet-rings"]);
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.move-up", { widget: name("fleet-rings") }) }));
      expect(order(list).slice(0, 2)).toEqual(["fleet-rings", "geo-map"]);
    });

    it("warns before the tab is closed with unsaved changes, and not otherwise", async () => {
      await openEditor();
      const clean = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(clean);
      expect(clean.defaultPrevented).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
      const dirty = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(dirty);
      expect(dirty.defaultPrevented).toBe(true);
    });

    it("keeps my copy when someone else saved first: saves again against their version", async () => {
      await openEditor();
      const theirs: DashboardLayout = { version: 1, widgets: [FIVE.widgets[4]!] };
      let first = true;
      const calls = stubWrites((call) => {
        if (first) {
          first = false;
          return { status: 409, body: { error: { message: "saved elsewhere" }, current: dashboard(theirs, "2026-10-22T10:30:00.000Z") } };
        }
        return { status: 200, body: dashboard((call.body as { layout: DashboardLayout }).layout, "2026-10-22T11:00:00.000Z") };
      });
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("geo-map") }) }));
      fireEvent.click(screen.getByRole("button", { name: t("action.save") }));
      fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: t("dashboard.conflict.mine") }));
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls[1]?.body).toMatchObject({ updatedAt: "2026-10-22T10:30:00.000Z" });
      expect((calls[1]!.body as { layout: DashboardLayout }).layout.widgets).toHaveLength(4);
      await waitFor(() => expect(screen.queryByRole("list", { name: t("dashboard.edit.list-label") })).toBeNull());
    });

    it("says why a reset failed and stays in the editor", async () => {
      await openEditor({ version: 1, widgets: [FIVE.widgets[4]!] });
      stubWrites(() => ({ status: 500, body: { error: { message: "locked" } } }));
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.reset") }));
      const dialog = await screen.findByRole("dialog", { name: t("dashboard.reset.title") });
      fireEvent.click(within(dialog).getByRole("button", { name: t("dashboard.reset.confirm") }));
      expect(await screen.findByRole("alert")).toHaveTextContent(t("dashboard.save-failed", { error: "locked" }));
      expect(screen.getByRole("list", { name: t("dashboard.edit.list-label") })).toBeInTheDocument();
    });

    it("lets a filter chip be turned on and off again, and closes the panel from its button", async () => {
      await openEditor();
      const button = screen.getByRole("button", { name: t("dashboard.filter.button", { widget: name("fleet-list") }) });
      fireEvent.click(button);
      const providers = screen.getByRole("toolbar", { name: t("dashboard.filter.providers") });
      fireEvent.click(within(providers).getByRole("button", { name: "GitHub" }));
      expect(within(providers).getByRole("button", { name: "GitHub" })).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(within(providers).getByRole("button", { name: "GitHub" }));
      expect(within(providers).getByRole("button", { name: "GitHub" })).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-expanded", "false");
    });

    it("says when there are no groups to filter by", async () => {
      renderWithProviders(
        withMenu,
        { status: { ...status, groups: [] }, history, dashboard: dashboard() },
        "/",
      );
      await userEvent.click(await screen.findByRole("button", { name: t("dashboards.menu", { name: "Overview" }) }));
      const item = await screen.findByRole("menuitem", { name: t("dashboard.customise") });
      await waitFor(() => expect(item).not.toHaveAttribute("aria-disabled"));
      await userEvent.click(item);
      await screen.findByRole("list", { name: t("dashboard.edit.list-label") });
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.filter.button", { widget: name("fleet-list") }) }));
      expect(await screen.findByText(t("dashboard.filter.no-groups"))).toBeInTheDocument();
    });

    it("strikes through a provider the tile names that the fleet no longer has", async () => {
      await openEditor({ version: 1, widgets: [{ id: "tile", type: "provider-tile", width: "half", props: { provider: "heroku" } }] });
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.provider.button", { widget: name("provider-tile") }) }));
      const picker = screen.getByRole("radiogroup", { name: t("dashboard.provider.label") });
      const gone = within(picker).getByRole("radio", { name: t("dashboard.filter.removed", { name: "heroku" }) });
      expect(gone.className).toContain("line-through");
      expect(gone).toHaveAttribute("aria-checked", "true");
    });

    it("closes a widget's filter panel when that widget is removed", async () => {
      await openEditor();
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.filter.button", { widget: name("fleet-list") }) }));
      expect(screen.getByRole("toolbar", { name: t("dashboard.filter.providers") })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: t("dashboard.remove", { widget: name("fleet-list") }) }));
      await waitFor(() => expect(screen.queryByRole("toolbar", { name: t("dashboard.filter.providers") })).toBeNull());
    });

    it("on an empty dashboard, hands focus to the button that adds a widget", async () => {
      renderWithProviders(withMenu, { status, history, dashboard: dashboard({ version: 1, widgets: [] }) }, "/");
      await userEvent.click(await screen.findByRole("button", { name: t("dashboards.menu", { name: "Overview" }) }));
      const item = await screen.findByRole("menuitem", { name: t("dashboard.customise") });
      await waitFor(() => expect(item).not.toHaveAttribute("aria-disabled"));
      await userEvent.click(item);
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: t("dashboard.add") })));
    });

    it("says when the saved layout was unreadable and the default is being edited", async () => {
      renderWithProviders(withMenu, { status, history, dashboard: { ...dashboard(), layoutInvalid: true } }, "/");
      await userEvent.click(await screen.findByRole("button", { name: t("dashboards.menu", { name: "Overview" }) }));
      const item = await screen.findByRole("menuitem", { name: t("dashboard.customise") });
      await waitFor(() => expect(item).not.toHaveAttribute("aria-disabled"));
      await userEvent.click(item);
      expect(await screen.findByText(t("dashboard.invalid"))).toBeInTheDocument();
    });
  });
});
