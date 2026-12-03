import { describe, it, expect } from "vitest";
import { clampScale, computeDragScale } from "../src/js/view/keyboardResize.js";

const startRect = { left: 100, top: 50, width: 400, height: 200 };

describe("computeDragScale", () => {
  it("keeps the scale when the pointer is on the starting corner", () => {
    const scale = computeDragScale({
      startRect,
      startScale: 1,
      pointerX: 500,
      pointerY: 250,
    });
    expect(scale).toBeCloseTo(1);
  });

  it("doubles when the corner is dragged to twice the size", () => {
    // center x = 300; doubled width 800 puts right edge at 700; doubled height puts bottom at 450
    const scale = computeDragScale({
      startRect,
      startScale: 1.5,
      pointerX: 700,
      pointerY: 450,
    });
    expect(scale).toBeCloseTo(3);
  });

  it("shrinks when the corner is dragged inward", () => {
    const scale = computeDragScale({
      startRect,
      startScale: 1,
      pointerX: 400,
      pointerY: 150,
    });
    expect(scale).toBeCloseTo(0.5);
  });
});

describe("clampScale", () => {
  it("clamps to the configured range", () => {
    expect(clampScale(0.1)).toBe(0.5);
    expect(clampScale(10)).toBe(3);
    expect(clampScale(1.2)).toBe(1.2);
  });

  it("respects a smaller maximum", () => {
    expect(clampScale(2, 1.4)).toBe(1.4);
  });
});
