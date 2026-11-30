import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PULL_MAX, PULL_THRESHOLD, usePullToRefresh } from "./usePullToRefresh.ts";

function Probe({ refresh }: { refresh: () => Promise<unknown> }) {
  const { state, distance } = usePullToRefresh(refresh);
  return (
    <p data-testid="pull" data-distance={distance}>
      {state}
    </p>
  );
}

const touch = (type: string, x: number, y: number, extra = 1): void => {
  const touches = Array.from({ length: extra }, () => ({ clientX: x, clientY: y }));
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "touches", { value: type === "touchend" || type === "touchcancel" ? [] : touches });
  document.dispatchEvent(event);
};
const state = (): string => screen.getByTestId("pull").textContent ?? "";

beforeEach(() => {
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.style.overscrollBehaviorY = "";
});

describe("usePullToRefresh", () => {
  it("follows a downward drag, damped, and arms past the threshold", () => {
    render(<Probe refresh={async () => undefined} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 140));
    expect(state()).toBe("pulling");
    expect(Number(screen.getByTestId("pull").dataset.distance)).toBe(20);
    act(() => touch("touchmove", 100, 400));
    expect(state()).toBe("ready");
    expect(Number(screen.getByTestId("pull").dataset.distance)).toBe(PULL_MAX);
  });

  it("lets go of a drag that was not armed", () => {
    render(<Probe refresh={async () => undefined} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 130));
    act(() => touch("touchend", 100, 130));
    expect(state()).toBe("idle");
  });

  it("refreshes on release when armed, says done, then closes again", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => undefined);
    render(<Probe refresh={refresh} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 300));
    await act(async () => touch("touchend", 100, 300));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(state()).toBe("done");
    expect(Number(screen.getByTestId("pull").dataset.distance)).toBe(PULL_THRESHOLD);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    expect(state()).toBe("idle");
  });

  it("says the refresh failed, and keeps saying so a little longer", async () => {
    vi.useFakeTimers();
    render(<Probe refresh={async () => Promise.reject(new Error("offline"))} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 300));
    await act(async () => touch("touchend", 100, 300));
    expect(state()).toBe("failed");
    await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    expect(state()).toBe("failed");
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(state()).toBe("idle");
  });

  it("ignores a sideways drag, an upward one, and one that began below the top of the page", () => {
    render(<Probe refresh={async () => undefined} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 200, 130));
    expect(state()).toBe("idle");
    act(() => touch("touchmove", 100, 60));
    expect(state()).toBe("idle");
    act(() => touch("touchend", 100, 60));

    Object.defineProperty(window, "scrollY", { configurable: true, value: 40 });
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 300));
    expect(state()).toBe("idle");
  });

  it("gives up on a pull that turns sideways after it began", () => {
    render(<Probe refresh={async () => undefined} />);
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 160));
    expect(state()).toBe("pulling");
    act(() => touch("touchmove", 300, 160));
    expect(state()).toBe("idle");
  });

  it("does not start a second pull while one is refreshing, or from a two-finger touch", async () => {
    let finish: () => void = () => undefined;
    const refresh = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<Probe refresh={refresh} />);
    act(() => touch("touchstart", 100, 100, 2));
    act(() => touch("touchmove", 100, 300));
    expect(state()).toBe("idle");

    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 300));
    await act(async () => touch("touchend", 100, 300));
    expect(state()).toBe("polling");
    act(() => touch("touchstart", 100, 100));
    act(() => touch("touchmove", 100, 300));
    expect(state()).toBe("polling");
    await act(async () => finish());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("ignores a release it never saw the start of, and gives the page back its overscroll on unmount", () => {
    const view = render(<Probe refresh={async () => undefined} />);
    act(() => touch("touchend", 0, 0));
    expect(state()).toBe("idle");
    expect(document.documentElement.style.overscrollBehaviorY).not.toBe("");
    view.unmount();
    expect(document.documentElement.style.overscrollBehaviorY).toBe("");
  });
});
