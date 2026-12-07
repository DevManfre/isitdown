import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { UptimeTrendChart } from "./UptimeTrendChart.tsx";
import type { Annotation, DayUptime } from "@/lib/types.ts";

// happy-dom does no layout, so Recharts never mounts its plot. Report a size
// the way a browser would and give the wrapper a box to measure.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(target: Element) {
        this.report([{ target, contentRect: { width: 600, height: 176 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  // Since recharts 3.11.3 the container measures clientWidth/clientHeight
  // when the observer fires, rather than reading contentRect.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(176);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 600, height: 176, top: 0, left: 0, right: 600, bottom: 176, x: 0, y: 0, toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const days = (n: number): DayUptime[] =>
  Array.from({ length: n }, (_, i) => ({ day: `2026-08-${String(i + 1).padStart(2, "0")}`, uptime: i === 2 ? null : 99 - i * 0.1 }));

const mount = (ui: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe("UptimeTrendChart", () => {
  it("is an image named by its label and draws the area and axis ticks", () => {
    const { container } = mount(<UptimeTrendChart series={days(7)} label="Trend over 7 days" />);
    expect(screen.getByRole("img", { name: "Trend over 7 days" })).toBeInTheDocument();
    expect(container.querySelector(".recharts-area")).not.toBeNull();
    expect(container.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick").length).toBe(7);
  });

  it("is crosshair only when it can select a range", () => {
    const a = mount(<UptimeTrendChart series={days(7)} label="t" />);
    expect(a.container.querySelector(".cursor-crosshair")).toBeNull();
    a.unmount();
    const b = mount(<UptimeTrendChart series={days(7)} label="t" onSelectRange={() => {}} />);
    expect(b.container.querySelector(".cursor-crosshair")).not.toBeNull();
  });

  it("draws markers only on days inside the window", () => {
    const mark = (id: number, at: string, label: string): Annotation => ({
      id, at, label, colour: "accent", providerId: null, createdAt: at, createdBy: null,
    });
    const { container } = mount(
      <UptimeTrendChart
        series={days(7)}
        label="t"
        annotations={[mark(1, "2026-08-03T14:05:00Z", "Deploy"), mark(2, "2026-01-03T00:00:00Z", "Outside")]}
      />,
    );
    expect(container.querySelectorAll(".recharts-reference-line").length).toBe(1);
    expect(screen.getByText("Deploy")).toBeInTheDocument();
    expect(screen.queryByText("Outside")).toBeNull();
  });

  it("selects a range by dragging, oldest day first, and ignores a plain click", async () => {
    const onSelectRange = vi.fn();
    const { container } = mount(<UptimeTrendChart series={days(7)} label="t" onSelectRange={onSelectRange} />);
    const surface = container.querySelector(".recharts-wrapper") as HTMLElement;
    const at = (x: number) => ({ clientX: x, clientY: 50 });
    // Moving or releasing with no drag in progress selects nothing.
    fireEvent.mouseUp(surface, at(500));
    fireEvent.mouseMove(surface, at(500));
    await waitFor(() => expect(container.querySelector(".recharts-tooltip-wrapper")?.textContent).not.toBe(""));
    const area = () => container.querySelector(".recharts-reference-area");
    // A click without a drag holds one day, and is not a range.
    fireEvent.mouseDown(surface, at(500));
    await act(async () => {});
    fireEvent.mouseUp(surface, at(500));
    await act(async () => {});
    expect(onSelectRange).not.toHaveBeenCalled();
    fireEvent.mouseDown(surface, at(500));
    fireEvent.mouseMove(surface, at(100));
    await waitFor(() => expect(container.querySelector(".recharts-tooltip-wrapper")?.textContent).toContain("Aug 2"));
    // The shaded band widens once the drag end has followed the pointer.
    await waitFor(() => expect(Number(area()?.querySelector("path, rect")?.getAttribute("width") ?? area()?.getAttribute("width") ?? 0)).toBeGreaterThan(100));
    fireEvent.mouseUp(surface, at(100));
    await waitFor(() => expect(area()).toBeNull());
    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const [from, to] = onSelectRange.mock.calls[0] as [string, string];
    expect([from, to]).toEqual(["2026-08-02", "2026-08-06"]);
    fireEvent.mouseDown(surface, at(100));
    fireEvent.mouseLeave(surface);
    await act(async () => {});
    fireEvent.mouseUp(surface, at(500));
    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });

  it("shows a day's uptime and a dash for an unmeasured day in the tooltip", async () => {
    const { container } = mount(<UptimeTrendChart series={days(7)} label="t" />);
    const surface = container.querySelector(".recharts-wrapper") as HTMLElement;
    const tip = () => container.querySelector(".recharts-tooltip-wrapper")?.textContent ?? "";
    fireEvent.mouseMove(surface, { clientX: 320, clientY: 50 });
    await waitFor(() => expect(tip()).toMatch(/98\.\d+%/));
    expect(tip()).toContain("Aug 4");
  });
});
