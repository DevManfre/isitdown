import { afterEach, describe, expect, it } from "vitest";
import { findAnchor, TOUR_STEPS } from "./tourSteps.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

const anchor = (name: string, size: { width: number; height: number }): HTMLElement => {
  const element = document.createElement("div");
  element.dataset["tour"] = name;
  element.getBoundingClientRect = () => ({ ...size, x: 0, y: 0, top: 0, left: 0, right: size.width, bottom: size.height, toJSON: () => ({}) });
  document.body.appendChild(element);
  return element;
};

describe("findAnchor", () => {
  it("finds an element that is on the page and drawn", () => {
    const element = anchor("rail", { width: 100, height: 40 });
    expect(findAnchor("rail")).toBe(element);
  });

  it("skips a step whose element is missing or has no size", () => {
    expect(findAnchor("search")).toBeNull();
    anchor("tile", { width: 0, height: 40 });
    anchor("nav-settings", { width: 40, height: 0 });
    expect(findAnchor("tile")).toBeNull();
    expect(findAnchor("nav-settings")).toBeNull();
  });

  it("points every step at a distinct anchor", () => {
    expect(new Set(TOUR_STEPS.map((step) => step.anchor)).size).toBe(TOUR_STEPS.length);
  });
});
