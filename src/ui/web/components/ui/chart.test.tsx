import { render, screen } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ChartContainer,
  ChartLegendContent,
  ChartTooltipContent,
  type ChartConfig,
} from "./chart.tsx";

// Recharts only mounts its children once its container reports a size, and
// happy-dom has no layout: report one so the content components are reachable.
// Since recharts 3.11.3 the container measures clientWidth/clientHeight when
// the observer fires instead of reading contentRect, so both are stubbed.
beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe(target: Element) {
        this.report(
          [{ target, contentRect: { width: 400, height: 200 } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const config: ChartConfig = {
  up: { label: "Uptime", color: "var(--color-status-operational)" },
  down: { label: "Downtime", theme: { light: "var(--color-status-major-outage)", dark: "var(--color-status-partial-outage)" } },
  plain: { label: "Plain" },
  withIcon: { label: "Iconic", icon: () => <svg data-testid="cfg-icon" /> },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Props = any;

const tooltip = (props: Props) =>
  render(
    <ChartContainer config={config} id="t">
      <div>
        <ChartTooltipContent {...props} />
      </div>
    </ChartContainer>,
  );

const legend = (props: Props) =>
  render(
    <ChartContainer config={config} id="l">
      <div>
        <ChartLegendContent {...props} />
      </div>
    </ChartContainer>,
  );

const item = (over: Props = {}) => ({ name: "up", dataKey: "up", value: 1234, color: "var(--color-status-degraded)", ...over });

describe("ChartContainer / ChartStyle", () => {
  it("emits per-theme css variables for configured colours", () => {
    const { container } = tooltip({ active: false });
    const css = container.querySelector("style")?.innerHTML ?? "";
    expect(css).toContain("--color-up: var(--color-status-operational);");
    expect(css).toContain("--color-down: var(--color-status-major-outage);");
    expect(css).toContain('[data-theme="dark"] [data-chart=chart-t]');
    expect(css).toContain("--color-down: var(--color-status-partial-outage);");
    expect(css).not.toContain("--color-plain");
  });

  it("emits no style tag when nothing carries a colour", () => {
    const { container } = render(
      <ChartContainer config={{ a: { label: "A" } }}>
        <div />
      </ChartContainer>,
    );
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("[data-chart]")?.getAttribute("data-chart")).toMatch(/^chart-/);
  });

  it("throws when a tooltip is rendered outside a container", () => {
    const spy = console.error;
    console.error = () => {};
    try {
      expect(() => render(<ChartTooltipContent active payload={[item()]} />)).toThrow(/ChartContainer/);
    } finally {
      console.error = spy;
    }
  });
});

describe("ChartTooltipContent", () => {
  it("renders nothing when inactive or without payload", () => {
    const a = tooltip({ active: false, payload: [item()] });
    expect(a.container.querySelector(".recharts-responsive-container")?.textContent).toBe("");
    a.unmount();
    const b = tooltip({ active: true, payload: [] });
    expect(b.container.querySelector(".recharts-responsive-container")?.textContent).toBe("");
  });

  it("shows config label, formatted number and label from config key", () => {
    tooltip({ active: true, payload: [item()], label: "up" });
    expect(screen.getAllByText("Uptime").length).toBe(2);
    expect(screen.getByText((1234).toLocaleString())).toBeInTheDocument();
  });

  it("uses a plain string label when not in config, and hides it with hideLabel", () => {
    const a = tooltip({ active: true, payload: [item()], label: "Monday" });
    expect(screen.getByText("Monday")).toBeInTheDocument();
    a.unmount();
    tooltip({ active: true, payload: [item()], label: "Monday", hideLabel: true });
    expect(screen.queryByText("Monday")).toBeNull();
  });

  it("applies labelFormatter and labelClassName", () => {
    tooltip({
      active: true,
      payload: [item()],
      label: "Monday",
      labelFormatter: (v: unknown) => `fmt:${String(v)}`,
      labelClassName: "my-label",
    });
    const el = screen.getByText("fmt:Monday");
    expect(el).toHaveClass("my-label");
  });

  it("resolves the label through labelKey and the item's config", () => {
    tooltip({
      active: true,
      payload: [item({ payload: { kind: "down" } })],
      label: "ignored",
      labelKey: "kind",
    });
    expect(screen.getAllByText("Downtime").length).toBeGreaterThan(0);
    expect(screen.queryByText("ignored")).toBeNull();
  });

  it("renders no label when none resolves", () => {
    tooltip({ active: true, payload: [item({ name: "zzz", dataKey: "zzz" })] });
    expect(screen.getByText("zzz")).toBeInTheDocument();
    expect(document.querySelectorAll(".font-medium:not(.font-mono)").length).toBe(0);
  });

  it("looks up names through nameKey, including nested payload fields", () => {
    tooltip({
      active: true,
      payload: [item({ name: "raw", dataKey: "raw", payload: { series: "down" } })],
      nameKey: "series",
      hideLabel: true,
    });
    expect(screen.getByText("Downtime")).toBeInTheDocument();
    expect(screen.queryByText("raw")).toBeNull();
  });

  it("looks up names through a top-level payload field", () => {
    tooltip({
      active: true,
      payload: [item({ name: "raw", dataKey: "raw", group: "up" })],
      nameKey: "group",
      hideLabel: true,
    });
    expect(screen.getByText("Uptime")).toBeInTheDocument();
  });

  it("renders indicator variants with the item colour", () => {
    const sel = "div.shrink-0";
    const dot = tooltip({ active: true, payload: [item()], hideLabel: true });
    expect(dot.container.querySelector(sel)).toHaveClass("h-2.5", "w-2.5");
    expect((dot.container.querySelector(sel) as HTMLElement).style.getPropertyValue("--color-bg")).toBe("var(--color-status-degraded)");
    dot.unmount();
    const line = tooltip({ active: true, payload: [item()], indicator: "line", hideLabel: true });
    expect(line.container.querySelector(sel)).toHaveClass("w-1");
    line.unmount();
    const dashed = tooltip({ active: true, payload: [item()], indicator: "dashed", label: "up", color: "var(--color-status-unknown)" });
    const ind = dashed.container.querySelector(sel) as HTMLElement;
    expect(ind).toHaveClass("border-dashed", "my-0.5");
    expect(ind.style.getPropertyValue("--color-bg")).toBe("var(--color-status-unknown)");
  });

  it("falls back to the payload fill for the indicator colour", () => {
    const r = tooltip({ active: true, payload: [item({ payload: { fill: "var(--color-primary)" } })], hideLabel: true });
    expect((r.container.querySelector("div.shrink-0") as HTMLElement).style.getPropertyValue("--color-bg")).toBe("var(--color-primary)");
  });

  it("omits the indicator with hideIndicator and uses the config icon when present", () => {
    const a = tooltip({ active: true, payload: [item()], hideIndicator: true, hideLabel: true });
    expect(a.container.querySelector("div.shrink-0")).toBeNull();
    a.unmount();
    tooltip({ active: true, payload: [item({ name: "withIcon", dataKey: "withIcon" })], hideLabel: true });
    expect(screen.getByTestId("cfg-icon")).toBeInTheDocument();
  });

  it("filters type none items, prints string values and skips null values", () => {
    tooltip({
      active: true,
      hideLabel: true,
      payload: [
        item({ name: "hidden", dataKey: "hidden", type: "none" }),
        item({ name: "s", dataKey: "s", value: "text-val" }),
        item({ name: "n", dataKey: "n", value: null }),
      ],
    });
    expect(screen.queryByText("hidden")).toBeNull();
    expect(screen.getByText("text-val")).toBeInTheDocument();
    expect(screen.getByText("n")).toBeInTheDocument();
  });

  it("hands rendering to a custom formatter when value and name exist", () => {
    tooltip({
      active: true,
      hideLabel: true,
      formatter: (v: unknown, n: unknown) => <b data-testid="fmt">{`${String(n)}=${String(v)}`}</b>,
      payload: [item(), item({ name: "q", dataKey: "q", value: undefined })],
    });
    expect(screen.getByTestId("fmt")).toHaveTextContent("up=1234");
    expect(screen.getAllByTestId("fmt").length).toBe(1);
    expect(screen.getByText("q")).toBeInTheDocument();
  });

  it("uses dataKey, then 'value', when an item has no name", () => {
    tooltip({
      active: true,
      hideLabel: true,
      payload: [{ dataKey: "plain", value: 5 }, { value: 6 }],
    });
    expect(screen.getByText("Plain")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();
  });

  it("ignores non-object payload entries for config lookup", () => {
    tooltip({ active: true, hideLabel: true, payload: [item({ name: "x", dataKey: "x" })] });
    expect(screen.getByText("x")).toBeInTheDocument();
  });
});

describe("ChartLegendContent", () => {
  it("renders nothing without payload", () => {
    expect(legend({ payload: [] }).container.querySelector(".recharts-responsive-container")?.textContent).toBe("");
  });

  it("lists config labels with swatches in the item colour", () => {
    const r = legend({ payload: [item(), item({ dataKey: "down", color: "var(--color-accent)" })] });
    expect(screen.getByText("Uptime")).toBeInTheDocument();
    expect(screen.getByText("Downtime")).toBeInTheDocument();
    const sw = r.container.querySelectorAll("div.h-2.w-2");
    expect(sw.length).toBe(2);
    expect((sw[0] as HTMLElement).style.backgroundColor).toBe("var(--color-status-degraded)");
  });

  it("pads top vs bottom by verticalAlign", () => {
    const top = legend({ payload: [item()], verticalAlign: "top" });
    expect(top.container.querySelector(".pb-3")).not.toBeNull();
    top.unmount();
    const bottom = legend({ payload: [item()] });
    expect(bottom.container.querySelector(".pt-3")).not.toBeNull();
  });

  it("shows the config icon unless hideIcon, filters type none, honours nameKey", () => {
    const a = legend({ payload: [item({ dataKey: "withIcon" }), item({ dataKey: "hid", type: "none" })] });
    expect(screen.getByTestId("cfg-icon")).toBeInTheDocument();
    expect(a.container.querySelectorAll("div.h-2.w-2").length).toBe(0);
    a.unmount();
    const b = legend({ payload: [item({ dataKey: "withIcon" })], hideIcon: true });
    expect(screen.queryByTestId("cfg-icon")).toBeNull();
    expect(b.container.querySelectorAll("div.h-2.w-2").length).toBe(1);
    b.unmount();
    legend({ payload: [item({ dataKey: "zzz", kind: "down" })], nameKey: "kind" });
    expect(screen.getByText("Downtime")).toBeInTheDocument();
  });

  it("falls back to 'value' key when an item has no dataKey", () => {
    legend({ payload: [{ color: "var(--color-destructive)" }] });
    expect(document.querySelectorAll("div.h-2.w-2").length).toBe(1);
  });
});
