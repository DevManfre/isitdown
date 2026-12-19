import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createHashRouter, RouterProvider } from "react-router";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { SidebarProvider } from "@/components/ui/sidebar.tsx";
import { Rail } from "./Rail.tsx";

const status = {
  providers: [
    { id: "github", name: "GitHub", enabled: true, overallStatus: "operational", activeIncidents: [], uptime90: 99.9 },
    { id: "cf", name: "Cloudflare", enabled: true, overallStatus: "major_outage",
      activeIncidents: [{ id: "i1", name: "down", impact: "major", status: "investigating", updatedAt: "2026-08-21T00:00:00Z" }],
      uptime90: 90 },
  ],
  pollIntervalMinutes: 5, lastPollAt: null, nextPollAt: null,
};
const config = { polling: {}, services: [], channels: [{ id: "telegram", enabled: true, fields: [], locale: "", template: "" }] };

const releaseNotes = {
  currentVersion: "2.68.0",
  releases: [
    {
      version: "2.68.0",
      date: "2026-12-19",
      sections: [{ surface: "UI", items: [{ emoji: "✨", text: "Seed providers on first boot" }] }],
    },
  ],
};

let dashboards: unknown[] = [
  { id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "2026-08-21T00:00:00Z" },
];

// The rail is a `Sidebar`, so it needs the primitive's context — mounted the
// way App mounts it, with `open` pinned true, since that pin is what leaves the
// rail with no collapsed state to reach.
function Shell() {
  return (
    <SidebarProvider className="console" open>
      <Rail />
    </SidebarProvider>
  );
}

function mount(path = "/") {
  window.location.hash = `#${path}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createHashRouter([{ path: "*", element: <Shell /> }]);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true, status: 200,
    text: async () =>
      JSON.stringify(
        url.startsWith("/config/release-notes")
          ? releaseNotes
          : url.includes("/config")
            ? config
            : url === "/dashboards"
              ? dashboards
              : status,
      ),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("Rail", () => {
  it("links every nav route", async () => {
    mount();
    for (const label of ["nav.overview", "nav.providers", "nav.incidents", "nav.history", "nav.settings"]) {
      expect(await screen.findByText(i18n.t(label))).toBeInTheDocument();
    }
  });

  it("badges the provider count and the open-incident count", async () => {
    mount();
    expect(await screen.findByText("2")).toBeInTheDocument();  // providers
    expect(await screen.findByText("1")).toBeInTheDocument();  // open incidents
  });

  // A disabled provider stops being polled, so the incidents its last poll left
  // behind never resolve: counting them would pin the badge open for good.
  it("leaves a disabled provider out of both badges", async () => {
    // Cloudflare is the one carrying the open incident.
    const disabled = {
      ...status,
      providers: status.providers.map((provider) =>
        provider.id === "cf" ? { ...provider, enabled: false } : provider,
      ),
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify(url.startsWith("/config/release-notes") ? releaseNotes : url.includes("/config") ? config : url === "/dashboards" ? dashboards : disabled),
    })));
    mount();

    // One provider badge instead of two, which is also the proof that the
    // status response has landed before the incident badge's absence is read.
    expect(await screen.findByText("1")).toBeInTheDocument();
    const incidents = screen.getByText(i18n.t("nav.incidents")).closest("a");
    expect(incidents?.textContent).toBe(i18n.t("nav.incidents"));
  });

  // The rail is pinned open, so it carries no control of its own: every
  // interactive thing in it is a nav link. A button back in here is the pin
  // returning, and with it a collapsed state nothing is styled for any more.
  it("renders no collapse control", async () => {
    mount();
    await screen.findByText(i18n.t("nav.overview"));
    expect(screen.queryByRole("button")).toBeNull();
  });

  // `asChild` hands the row to NavLink, which means the primitive can no longer
  // read the active state out of NavLink's render prop — Rail.tsx computes it
  // with `matchPath` instead. The unended match is the part worth pinning: an
  // incident's own page is still the Incidents view.
  it("marks the row for the current view, and keeps it marked on a detail route", async () => {
    mount("/incidents/github/i1");
    expect(await screen.findByRole("link", { name: i18n.t("nav.incidents") }))
      .toHaveAttribute("data-active", "true");
    expect(screen.getByRole("link", { name: i18n.t("nav.overview") }))
      .toHaveAttribute("data-active", "false");
  });

  // The rail used to end in a chip per channel. With thirty of them it filled
  // the rail's whole lower half with names nothing is ever clicked in; the
  // channels live in Settings → Notifications, which says the same and more.
  it("lists no channels — only the views", async () => {
    mount();
    await screen.findByRole("link", { name: i18n.t("nav.overview") });
    // On the text rather than an element: a chip's name sits beside its dot,
    // split across nodes, where `queryByText` would not find it either way.
    expect(document.body.textContent).not.toContain("telegram");
    expect(screen.queryByText(i18n.t("nav.channels"))).not.toBeInTheDocument();
  });

  // Roadmap 4.2. A list of one would repeat the Overview row above it.
  it("lists no named dashboards while there is only one", async () => {
    mount();
    await screen.findByRole("link", { name: i18n.t("nav.overview") });
    expect(screen.queryByRole("list", { name: i18n.t("dashboards.rail-label") })).toBeNull();
  });

  it("lists the named dashboards under the Overview once there are two, home marked, the open one current", async () => {
    dashboards = [
      { id: "default", name: "Overview", home: false, isDefault: true, updatedAt: "2026-08-21T00:00:00Z" },
      { id: "il-mio-stack", name: "Il mio stack", home: true, isDefault: false, updatedAt: "2026-08-21T00:00:00Z" },
    ];
    try {
      mount("/overview/default");
      const list = await screen.findByRole("list", { name: i18n.t("dashboards.rail-label") });
      const stack = within(list).getByRole("link", { name: new RegExp(`^Il mio stack ${i18n.t("dashboards.home")}$`) });
      expect(stack).toHaveAttribute("href", "#/overview/il-mio-stack");
      expect(stack).not.toHaveAttribute("aria-current");
      expect(within(list).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
      // The one control that is not a link: it opens a dialog, it goes nowhere.
      expect(within(list).getByRole("button", { name: i18n.t("dashboards.new") })).toBeEnabled();
    } finally {
      dashboards = [{ id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "2026-08-21T00:00:00Z" }];
    }
  });

  it("marks home as current on the bare Overview address", async () => {
    dashboards = [
      { id: "default", name: "Overview", home: false, isDefault: true, updatedAt: "2026-08-21T00:00:00Z" },
      { id: "ops", name: "Ops", home: true, isDefault: false, updatedAt: "2026-08-21T00:00:00Z" },
    ];
    try {
      mount("/overview");
      const list = await screen.findByRole("list", { name: i18n.t("dashboards.rail-label") });
      expect(within(list).getByRole("link", { name: /^Ops/ })).toHaveAttribute("aria-current", "page");
    } finally {
      dashboards = [{ id: "default", name: "Overview", home: true, isDefault: true, updatedAt: "2026-08-21T00:00:00Z" }];
    }
  });

  // The brand mark sits next to the product name, so it has to stay out of the
  // accessibility tree: labelled, it would have a screen reader announce
  // "IsItDown" twice over.
  it("brands the header with a decorative mark", async () => {
    const { container } = mount();
    await screen.findByText(i18n.t("app.name"));
    const mark = container.querySelector('[data-slot="brand-mark"]');
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute("aria-hidden", "true");
  });

  const summary = (id: string, name: string, home = false) => ({ id, name, home, isDefault: id === "default", updatedAt: "2026-08-21T00:00:00Z" });

  it("asks to create a dashboard, copying the open one when on the Overview", async () => {
    dashboards = [summary("default", "Overview", true), summary("ops", "Ops")];
    const asked: unknown[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("isitdown:dashboard-command", listen);
    try {
      mount("/overview/ops");
      const list = await screen.findByRole("list", { name: i18n.t("dashboards.rail-label") });
      await userEvent.click(within(list).getByRole("button", { name: i18n.t("dashboards.new") }));
      expect(asked).toEqual([{ kind: "create", from: "ops" }]);
    } finally {
      window.removeEventListener("isitdown:dashboard-command", listen);
      dashboards = [summary("default", "Overview", true)];
    }
  });

  it("asks for a blank dashboard from anywhere but the Overview", async () => {
    dashboards = [summary("default", "Overview", true), summary("ops", "Ops")];
    const asked: unknown[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("isitdown:dashboard-command", listen);
    try {
      mount("/history");
      const list = await screen.findByRole("list", { name: i18n.t("dashboards.rail-label") });
      await userEvent.click(within(list).getByRole("button", { name: i18n.t("dashboards.new") }));
      expect(asked).toEqual([{ kind: "create", from: undefined }]);
    } finally {
      window.removeEventListener("isitdown:dashboard-command", listen);
      dashboards = [summary("default", "Overview", true)];
    }
  });

  it("stops offering new dashboards at the limit, and says why", async () => {
    dashboards = Array.from({ length: 20 }, (_, i) => summary(i === 0 ? "default" : `d${i}`, `Board ${i}`, i === 0));
    try {
      mount("/overview");
      const list = await screen.findByRole("list", { name: i18n.t("dashboards.rail-label") });
      const add = within(list).getByRole("button", { name: i18n.t("dashboards.new") });
      expect(add).toBeDisabled();
      expect(add).toHaveAttribute("title", i18n.t("dashboards.full", { max: 20 }));
    } finally {
      dashboards = [summary("default", "Overview", true)];
    }
  });

  it("opens what's new in the running version from the foot of the rail (roadmap 10.15)", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: i18n.t("whats-new.rail") }));
    const panel = await screen.findByRole("dialog", { name: i18n.t("whats-new.sheet-title") });
    expect(within(panel).getByText(/You're running 2\.68\.0\./)).toBeInTheDocument();
    expect(within(panel).getByText("Seed providers on first boot")).toBeInTheDocument();
    expect(within(panel).getByText(i18n.t("whats-new.in-use"))).toBeInTheDocument();
  });
});
