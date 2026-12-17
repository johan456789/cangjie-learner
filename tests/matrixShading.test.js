import { describe, it, expect } from "vitest";
import {
  findMatrixMaxima,
  computeCellShade,
} from "../src/js/view/matrixShading.js";

describe("findMatrixMaxima", () => {
  it("splits the largest diagonal count from the largest off-diagonal count", () => {
    const matrix = {
      a: { a: 233, b: 14, c: 0 },
      b: { a: 3, b: 149, c: 1 },
      c: { a: 0, b: 0, c: 90 },
    };
    expect(findMatrixMaxima(matrix, ["a", "b", "c"])).toEqual({
      correct: 233,
      wrong: 14,
    });
  });

  it("returns zeros for an empty matrix", () => {
    const matrix = { a: { a: 0, b: 0 }, b: { a: 0, b: 0 } };
    expect(findMatrixMaxima(matrix, ["a", "b"])).toEqual({
      correct: 0,
      wrong: 0,
    });
  });

  it("treats missing rows or cells as zero", () => {
    expect(findMatrixMaxima({ a: { a: 5 } }, ["a", "b"])).toEqual({
      correct: 5,
      wrong: 0,
    });
  });
});

describe("computeCellShade", () => {
  it("is 1 for the largest count in its colour", () => {
    expect(computeCellShade(233, 233)).toBeCloseTo(1);
    expect(computeCellShade(14, 14)).toBeCloseTo(1);
  });

  it("is 0 for an empty cell", () => {
    expect(computeCellShade(0, 233)).toBe(0);
  });

  it("is 0 when there is no maximum to scale against", () => {
    expect(computeCellShade(5, 0)).toBe(0);
  });

  it("uses log(1+n)/log(1+max), so 1 vs 14 is clearly distinguishable", () => {
    expect(computeCellShade(1, 14)).toBeCloseTo(Math.log(2) / Math.log(15));
    expect(computeCellShade(14, 14) - computeCellShade(1, 14)).toBeGreaterThan(
      0.7,
    );
  });

  it("increases monotonically with count", () => {
    const shades = [1, 2, 5, 10, 14].map((n) => computeCellShade(n, 14));
    expect(shades).toEqual([...shades].sort((x, y) => x - y));
  });
});
