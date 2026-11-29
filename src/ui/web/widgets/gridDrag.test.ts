import { describe, expect, it } from "vitest";
import { dropIndex, readSlots, type Slot } from "./gridDrag.ts";

// A 6-column grid, 600px wide: one full-width row, then two halves, then a third.
const slots: Slot[] = [
  { left: 0, top: 0, width: 600, height: 100 },
  { left: 0, top: 116, width: 292, height: 80 },
  { left: 308, top: 116, width: 292, height: 120 },
  { left: 0, top: 252, width: 192, height: 60 },
];

describe("dropIndex", () => {
  it("is the slot under the pointer", () => {
    expect(dropIndex(slots, { x: 400, y: 150 }, 0)).toBe(2);
    expect(dropIndex(slots, { x: 50, y: 270 }, 0)).toBe(3);
  });

  it("moves sideways as well as down — a half can trade places with its neighbour", () => {
    expect(dropIndex(slots, { x: 100, y: 150 }, 2)).toBe(1);
  });

  it("never answers the dragged widget's own slot, which is always under the pointer", () => {
    expect(dropIndex(slots, { x: 10, y: 10 }, 0)).toBe(0);
  });

  it("keeps the current index over a gap or outside the grid, so a drag does not flicker between slots", () => {
    expect(dropIndex(slots, { x: 300, y: 150 }, 1)).toBe(1);
    expect(dropIndex(slots, { x: 900, y: 900 }, 2)).toBe(2);
  });
});

describe("readSlots", () => {
  it("reads each cell's box off the page, in the order given", () => {
    const cell = (left: number, top: number, width: number, height: number) => {
      const el = document.createElement("div");
      for (const [key, value] of Object.entries({ offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height })) {
        Object.defineProperty(el, key, { value });
      }
      return el;
    };
    expect(readSlots([cell(0, 0, 600, 100), cell(308, 116, 292, 120)])).toEqual([
      { left: 0, top: 0, width: 600, height: 100 },
      { left: 308, top: 116, width: 292, height: 120 },
    ]);
  });
});
