import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { CoverageProvider } from "@/lib/coverage.tsx";
import { LatencyChart } from "./LatencyChart.tsx";
import { PollStrip } from "./PollStrip.tsx";
import { StatusLegend } from "./StatusLegend.tsx";
import { TrendSparkline } from "./TrendSparkline.tsx";
import { UptimeArc } from "./UptimeArc.tsx";
import { UptimeBarRow } from "./UptimeBarRow.tsx";
import { UptimeCompareChart } from "./UptimeCompareChart.tsx";
import type { LatencyResponse, OverallStatus } from "@/lib/types.ts";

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

const hover = async (container: HTMLElement, x = 100) => {
  fireEvent.mouseMove(container.querySelector(".recharts-wrapper") as HTMLElement, { clientX: x, clientY: 20 });
  await waitFor(() => expect(container.querySelector(".recharts-tooltip-wrapper")?.textContent).not.toBe(""));
  return container.querySelector(".recharts-tooltip-wrapper")?.textContent ?? "";
};

const mount = (ui: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe("UptimeArc", () => {
  it("states the fleet figure and prints it in the middle", () => {
    mount(<UptimeArc value={99.5} />);
    expect(screen.getByRole("img", { name: "Fleet uptime over the last 90 days: 99.5%" })).toBeInTheDocument();
    expect(screen.getByText("99.5%")).toBeInTheDocument();
  });

  it("draws nothing but the track for zero, and a visible sliver for a tiny value", () => {
    const zero = mount(<UptimeArc value={0} />);
    expect(zero.container.querySelector(".anim-arc")?.getAttribute("stroke-dasharray")).toMatch(/^0\.00 /);
    zero.unmount();
    const tiny = mount(<UptimeArc value={0.5} />);
    const [drawn = 0, circumference = 1] = (tiny.container.querySelector(".anim-arc")?.getAttribute("stroke-dasharray") ?? "").split(" ").map(Number);
    expect(drawn / circumference).toBeCloseTo(0.02, 3);
  });

  it("takes a custom label, colour and size", () => {
    const { container } = mount(<UptimeArc value={50} label="Custom" color="red" size={200} />);
    expect(screen.getByRole("img", { name: "Custom" })).toHaveAttribute("width", "200");
    expect(container.querySelector(".anim-arc")).toHaveAttribute("stroke", "red");
  });
});

describe("TrendSparkline", () => {
  it("says the range it spans", () => {
    mount(<TrendSparkline series={[{ day: "2026-08-01", uptime: 98 }, { day: "2026-08-02", uptime: 100 }, { day: "2026-08-03", uptime: null }]} />);
    expect(screen.getByRole("img")).toHaveAccessibleName("Daily uptime over 3 days, between 98 and 100 percent");
  });

  it("says nothing was measured when every day is null", () => {
    mount(<TrendSparkline series={[{ day: "2026-08-01", uptime: null }]} />);
    expect(screen.getByRole("img")).toHaveAccessibleName("Daily uptime over 1 days: nothing measured yet");
  });
});

const bucket = (i: number, status: OverallStatus) => ({ day: `2026-08-${String(i + 1).padStart(2, "0")}`, status });

describe("PollStrip", () => {
  it("tallies the polls it draws, trimmed to the latest `size`", () => {
    const samples = (["operational", "degraded", "unknown", "operational"] as OverallStatus[]).map((overallStatus, i) => ({
      observedAt: `2026-08-01T00:0${i}:00Z`, overallStatus, ok: true,
    }));
    mount(<PollStrip samples={samples} size={3} />);
    expect(screen.getByRole("img")).toHaveAccessibleName("The last 3 polls: 1 operational, 1 with issues, 1 not measured");
  });
});

describe("StatusLegend", () => {
  it("lists the five statuses and no hatch key without partial days", () => {
    mount(<StatusLegend />);
    expect(screen.getByRole("list", { name: "Colour key" }).querySelectorAll("li")).toHaveLength(5);
    expect(screen.queryByText(/Hatched days/)).toBeNull();
  });

  it("adds the hatch key once a day is only partly covered", () => {
    mount(
      <CoverageProvider coverage={[{ day: "2026-08-01", observed: 0.3 }]}>
        <StatusLegend />
      </CoverageProvider>,
    );
    expect(screen.getByText("Hatched days are days the poller missed part of")).toBeInTheDocument();
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(6);
  });
});

describe("UptimeBarRow", () => {
  it("summarises the days and defines a hatch pattern only for partial days", () => {
    const { container } = mount(
      <CoverageProvider coverage={[{ day: "2026-08-02", observed: 0.2 }]}>
        <UptimeBarRow buckets={[bucket(0, "operational"), bucket(1, "degraded"), bucket(2, "unknown")]} />
      </CoverageProvider>,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName("Daily status over 3 days: 1 operational, 1 with issues, 1 not measured");
    expect(container.querySelectorAll("pattern")).toHaveLength(1);
  });

  it("shows the day and its status on hover, and no figure", async () => {
    const { container } = mount(<UptimeBarRow buckets={[bucket(0, "degraded"), bucket(1, "degraded")]} showAxis />);
    const text = await hover(container);
    expect(text).toMatch(/^Aug \d · /);
    expect(text).not.toMatch(/\d\d\.\d/);
  });

  it("makes room for the axis only when asked, and per scale", () => {
    const a = mount(<UptimeBarRow buckets={[bucket(0, "operational")]} scale="compact" />);
    expect(screen.getByRole("img")).toHaveStyle({ height: "22px" });
    a.unmount();
    mount(<UptimeBarRow buckets={[bucket(0, "operational")]} scale="poll" showAxis className="x-row" />);
    expect(screen.getByRole("img")).toHaveStyle({ height: "48px" });
    expect(screen.getByRole("img")).toHaveClass("x-row");
  });
});

const latency = (slowMs: number | null): LatencyResponse => ({
  provider: "github", range: "24h", slowMs, summary: null,
  points: [
    { at: "2026-08-01T00:00:00Z", p50: 100, p95: 400, samples: 3 },
    { at: "2026-08-01T01:00:00Z", p50: 120, p95: 500, samples: 3 },
  ],
});

describe("LatencyChart", () => {
  it("is named by its label and draws a threshold line only when the provider declares one", () => {
    const a = mount(<LatencyChart latency={latency(null)} label="Latency summary" />);
    expect(screen.getByRole("img", { name: "Latency summary" })).toBeInTheDocument();
    expect(a.container.querySelector(".recharts-reference-line")).toBeNull();
    a.unmount();
    const b = mount(<LatencyChart latency={latency(800)} label="Latency summary" />);
    expect(b.container.querySelector(".recharts-reference-line")).not.toBeNull();
    expect(screen.getByText("Slow at 800 ms")).toBeInTheDocument();
  });

  it("reads both percentiles in milliseconds on hover", async () => {
    const { container } = mount(<LatencyChart latency={latency(null)} label="l" />);
    const text = await hover(container, 590);
    expect(text).toContain("120 ms");
    expect(text).toContain("500 ms");
  });
});

describe("UptimeCompareChart", () => {
  it("draws one line per compared provider", () => {
    const { container } = mount(
      <UptimeCompareChart
        rows={[{ day: "2026-08-01", values: [99, null] }, { day: "2026-08-02", values: [98, 97] }]}
        labels={["GitHub", "Cloudflare"]}
        label="Compare"
      />,
    );
    expect(screen.getByRole("img", { name: "Compare" })).toBeInTheDocument();
    expect(container.querySelectorAll(".recharts-line")).toHaveLength(2);
  });

  it("shows each provider's percentage and a dash where one was not measured", async () => {
    const { container } = mount(
      <UptimeCompareChart
        rows={[{ day: "2026-08-01", values: [99, null] }, { day: "2026-08-02", values: [98, 97] }]}
        labels={["GitHub", "Cloudflare"]}
        label="Compare"
      />,
    );
    const text = await hover(container, 48);
    expect(text).toContain("Aug 1");
    expect(text).toContain("99.00%");
  });
});
