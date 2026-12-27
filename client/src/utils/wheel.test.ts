import { describe, expect, it } from "vitest";
import { wheelIndex, wheelOffset, wheelPull, wheelRest } from "./wheel";

describe("a wheel of three or more", () => {
  it("should go on past either end", () => {
    expect([-1, 0, 2, 3, 7].map((p) => wheelIndex(p, 3))).toEqual([2, 0, 2, 0, 1]);
    expect(wheelPull(-4.5, 3)).toBe(-4.5);
  });

  it("should keep every option by the shorter way round", () => {
    expect([0, 1, 2].map((i) => wheelOffset(i, 0, 3))).toEqual([0, 1, -1]);
    expect([0, 1, 2, 3].map((i) => wheelOffset(i, 5, 4))).toEqual([-1, 0, 1, 2].map((o) => (o === 2 ? -2 : o)));
  });

  it("should carry on with a flick, but never past every option", () => {
    expect(wheelRest(0.4, 0, 3)).toBe(0);
    expect(wheelRest(0.4, 0.005, 3)).toBe(1);
    expect(wheelRest(0, 1, 3)).toBe(2);
    expect(wheelRest(0, -1, 3)).toBe(-2);
  });
});

describe("a wheel of two", () => {
  it("should end instead of looping", () => {
    expect([0, 1].map((i) => wheelOffset(i, 0, 2))).toEqual([0, 1]);
    expect(wheelRest(0, -1, 2)).toBe(0);
    expect(wheelRest(1, 1, 2)).toBe(1);
  });

  it("should resist a pull past its end", () => {
    expect(wheelPull(0.5, 2)).toBe(0.5);
    expect(wheelPull(2, 2)).toBeCloseTo(1.3);
    expect(wheelPull(-1, 2)).toBeCloseTo(-0.3);
  });
});
