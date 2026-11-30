import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import type { ProviderStatus } from "@/lib/types.ts";
import { MobileProblems } from "./MobileProblems.tsx";

const patch = vi.fn();
const pollNow = vi.fn(() => Promise.resolve());

vi.mock("@/hooks/queries.ts", () => ({
  usePollNow: () => ({ mutateAsync: pollNow }),
  useServiceMutations: () => ({ patch: { mutate: patch } }),
}));

function provider(id: string, name: string, overallStatus: string, extra: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    id,
    name,
    enabled: true,
    overallStatus,
    activeIncidents: [],
    components: [],
    ...extra,
  } as unknown as ProviderStatus;
}

const fleet = [
  provider("stripe", "Stripe", "operational"),
  provider("github", "GitHub", "major_outage"),
  provider("cf", "Cloudflare", "degraded"),
];

function mount(providers: ProviderStatus[] = fleet) {
  return render(
    <MemoryRouter>
      <MobileProblems providers={providers} />
    </MemoryRouter>,
  );
}

function touch(type: string, y: number, x = 100): void {
  const touches = type === "touchend" ? [] : [{ clientX: x, clientY: y }];
  fireEvent(document, Object.assign(new Event(type, { bubbles: true }), { touches }));
}

beforeEach(() => {
  patch.mockClear();
  pollNow.mockClear();
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
});
afterEach(() => vi.useRealTimers());

describe("MobileProblems", () => {
  it("lists what needs attention and folds the healthy providers away", async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.getByText("Cloudflare")).toBeInTheDocument();
    // The status is said in words, not by colour alone.
    expect(screen.getByText(new RegExp(i18n.t("status.major-outage")))).toBeInTheDocument();
    expect(screen.queryByText("Stripe")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: i18n.t("mobile.show-all") }));
    expect(screen.getByText("Stripe")).toBeInTheDocument();
  });

  it("says so when nothing needs attention", () => {
    mount([provider("stripe", "Stripe", "operational")]);
    expect(screen.getByText(i18n.t("mobile.all-clear"))).toBeInTheDocument();
  });

  it("mutes from the row's menu, and Undo lifts it", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole("button", { name: i18n.t("mobile.row-options", { name: "GitHub" }) }));
    await user.click(await screen.findByRole("menuitem", { name: i18n.t("mute.for-120") }));
    expect(patch).toHaveBeenCalledWith({ id: "github", patch: { mutedUntil: expect.any(String) } });

    await user.click(screen.getByRole("button", { name: i18n.t("action.undo") }));
    expect(patch).toHaveBeenLastCalledWith({ id: "github", patch: { mutedUntil: null } });
  });

  it("polls when the page is pulled past the threshold and released", async () => {
    mount();
    touch("touchstart", 0);
    touch("touchmove", 200);
    expect(await screen.findByText(i18n.t("mobile.pull.release"))).toBeInTheDocument();
    await act(async () => touch("touchend", 200));
    expect(pollNow).toHaveBeenCalledTimes(1);
  });

  it("does not poll on a short pull", async () => {
    mount();
    touch("touchstart", 0);
    touch("touchmove", 40);
    await act(async () => touch("touchend", 40));
    expect(pollNow).not.toHaveBeenCalled();
  });

  it("leaves a sideways drag to the row, not the pull", async () => {
    mount();
    touch("touchstart", 0, 200);
    touch("touchmove", 30, 20);
    await act(async () => touch("touchend", 30));
    expect(pollNow).not.toHaveBeenCalled();
  });

  it("shows the pull's verdict: polling while it runs, done after, failed when it errors", async () => {
    let settle: (ok: boolean) => void = () => {};
    pollNow.mockImplementationOnce(() => new Promise<void>((resolve, reject) => { settle = (ok) => (ok ? resolve() : reject(new Error("x"))); }));
    mount();
    touch("touchstart", 0);
    touch("touchmove", 200);
    await act(async () => touch("touchend", 200));
    expect(screen.getByText(i18n.t("mobile.pull.polling"))).toBeInTheDocument();
    await act(async () => settle(true));
    expect(screen.getByText(i18n.t("mobile.pull.done"))).toBeInTheDocument();

    pollNow.mockImplementationOnce(() => Promise.reject(new Error("x")));
    await act(async () => { await new Promise((r) => setTimeout(r, 1600)); });
    touch("touchstart", 0);
    touch("touchmove", 200);
    await act(async () => touch("touchend", 200));
    expect(await screen.findByText(i18n.t("mobile.pull.failed"))).toBeInTheDocument();
  });

  it("hints how to pull while the finger is still short of the threshold", () => {
    mount();
    touch("touchstart", 0);
    touch("touchmove", 60);
    expect(screen.getByText(i18n.t("mobile.pull.hint"))).toBeInTheDocument();
  });

  it("hides the healthy list again", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole("button", { name: i18n.t("mobile.show-all") }));
    await user.click(screen.getByRole("button", { name: i18n.t("mobile.hide") }));
    expect(screen.queryByText("Stripe")).not.toBeInTheDocument();
  });

  it("offers Unmute on a muted provider, in its menu, and does not offer an Undo for it", async () => {
    const user = userEvent.setup();
    mount([provider("github", "GitHub", "major_outage", { mutedUntil: "2999-01-01T00:00:00.000Z" })]);
    expect(screen.getByText(new RegExp(i18n.t("mobile.muted")))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: i18n.t("mobile.row-options", { name: "GitHub" }) }));
    await user.click(await screen.findByRole("menuitem", { name: i18n.t("action.unmute") }));
    expect(patch).toHaveBeenCalledWith({ id: "github", patch: { mutedUntil: null } });
    expect(screen.queryByRole("button", { name: i18n.t("action.undo") })).not.toBeInTheDocument();
  });

  it("names the components that are down and when the incident last moved", () => {
    mount([
      provider("github", "GitHub", "partial_outage", {
        components: [
          { id: "a", name: "Actions", status: "major_outage" },
          { id: "b", name: "Pages", status: "operational" },
        ],
        activeIncidents: [{ updatedAt: new Date().toISOString() }],
      } as never),
    ]);
    expect(screen.getByText(/Actions/)).toBeInTheDocument();
    expect(screen.queryByText(/Pages/)).not.toBeInTheDocument();
  });

  it("drops the Undo bar by itself after a few seconds", async () => {
    mount();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: i18n.t("mobile.row-options", { name: "GitHub" }) }));
    await user.click(await screen.findByRole("menuitem", { name: i18n.t("mute.for-30") }));
    expect(screen.getByRole("button", { name: i18n.t("action.undo") })).toBeInTheDocument();
    await act(async () => { await new Promise((r) => setTimeout(r, 6200)); });
    expect(screen.queryByRole("button", { name: i18n.t("action.undo") })).not.toBeInTheDocument();
  }, 15000);

  describe("swipe to mute", () => {
    const row = (name: string) => screen.getByText(name).closest("[data-status]") as HTMLElement;
    const touchPointer = (el: HTMLElement, type: string, x: number, y = 0) =>
      fireEvent(el, Object.assign(new Event(type, { bubbles: true }), { pointerType: "touch", pointerId: 1, clientX: x, clientY: y }));

    beforeEach(() => {
      HTMLElement.prototype.setPointerCapture = vi.fn();
    });

    it("opens the row past halfway and mutes for an hour from what it uncovers", async () => {
      mount();
      const el = row("GitHub");
      touchPointer(el, "pointerdown", 300);
      touchPointer(el, "pointermove", 200);
      touchPointer(el, "pointerup", 200);
      expect(el.style.transform).toBe("translateX(-176px)");
      fireEvent.click(screen.getAllByRole("button", { name: i18n.t("mobile.mute-1h") })[0]!);
      expect(patch).toHaveBeenCalledWith({ id: "github", patch: { mutedUntil: expect.any(String) } });
      expect(row("GitHub").style.transform).toBe("translateX(0px)");
      expect(screen.getByText(i18n.t("mobile.muted-1h", { name: "GitHub" }))).toBeInTheDocument();
    });

    it("springs back when the swipe is short, and when it is cancelled", () => {
      mount();
      const el = row("GitHub");
      touchPointer(el, "pointerdown", 300);
      touchPointer(el, "pointermove", 260);
      touchPointer(el, "pointerup", 260);
      expect(el.style.transform).toBe("translateX(0px)");
      touchPointer(el, "pointerdown", 300);
      touchPointer(el, "pointermove", 150);
      touchPointer(el, "pointercancel", 150);
      expect(el.style.transform).toBe("translateX(0px)");
    });

    it("lets a mostly vertical gesture scroll the page instead", () => {
      mount();
      const el = row("GitHub");
      touchPointer(el, "pointerdown", 300, 0);
      touchPointer(el, "pointermove", 295, 40);
      touchPointer(el, "pointermove", 100, 40);
      expect(el.style.transform).toBe("translateX(0px)");
    });

    it("ignores a mouse, and a tiny wobble", () => {
      mount();
      const el = row("GitHub");
      fireEvent(el, Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "mouse", pointerId: 1, clientX: 300, clientY: 0 }));
      touchPointer(el, "pointermove", 100);
      expect(el.style.transform).toBe("translateX(0px)");
      touchPointer(el, "pointerdown", 300);
      touchPointer(el, "pointermove", 297);
      expect(el.style.transform).toBe("translateX(0px)");
    });

    it("on a muted row, the uncovered button unmutes", () => {
      mount([provider("github", "GitHub", "major_outage", { mutedUntil: "2999-01-01T00:00:00.000Z" })]);
      const el = row("GitHub");
      touchPointer(el, "pointerdown", 300);
      touchPointer(el, "pointermove", 100);
      touchPointer(el, "pointerup", 100);
      fireEvent.click(screen.getAllByRole("button", { name: i18n.t("action.unmute") })[0]!);
      expect(patch).toHaveBeenCalledWith({ id: "github", patch: { mutedUntil: null } });
    });

    it("mutes for 24 hours from the second button", () => {
      mount();
      fireEvent.click(screen.getAllByRole("button", { name: i18n.t("mobile.mute-24h"), hidden: true })[0]!);
      expect(screen.getByText(i18n.t("mobile.muted-24h", { name: "GitHub" }))).toBeInTheDocument();
    });
  });
});
