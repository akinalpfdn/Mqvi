import { describe, expect, it, vi } from "vitest";
import { cutBounds, cutPath, drawCut, evenBox, firstBox, isLargeEnough, moveBox, pinchBox, resizeBox, type Box, type Handle } from "./stickerCut";

const size = { width: 400, height: 200 };
const box: Box = { x: 100, y: 50, width: 100, height: 100 };
const inside = (b: Box) => b.x >= 0 && b.y >= 0 && b.x + b.width <= size.width + 1e-9 && b.y + b.height <= size.height + 1e-9;

describe("the box", () => {
  it("should start inside the picture, and turn even around its own middle", () => {
    expect(firstBox(size)).toEqual({ x: 20, y: 10, width: 360, height: 180 });
    expect(evenBox(firstBox(size))).toEqual({ x: 110, y: 10, width: 180, height: 180 });
  });

  it("should move with its size and stop at the edges", () => {
    expect(moveBox(box, { x: 30, y: -20 }, size)).toEqual({ ...box, x: 130, y: 30 });
    expect(moveBox(box, { x: 999, y: -999 }, size)).toEqual({ ...box, x: 300, y: 0 });
  });

  it.each<[Handle, Box]>([
    ["e", { x: 100, y: 50, width: 110, height: 100 }], ["w", { x: 110, y: 50, width: 90, height: 100 }],
    ["n", { x: 100, y: 70, width: 100, height: 80 }], ["s", { x: 100, y: 50, width: 100, height: 120 }],
    ["nw", { x: 110, y: 70, width: 90, height: 80 }], ["se", { x: 100, y: 50, width: 110, height: 120 }],
  ])("should pull only the sides of the handle (%s)", (handle, pulled) => {
    expect(resizeBox(box, handle, { x: 10, y: 20 }, size, false, 10)).toEqual(pulled);
  });

  it("should stay in the picture and above the least size for any pull of any handle", () => {
    for (const even of [true, false]) {
      for (const handle of ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const) {
        if (even && handle.length === 1) continue;
        for (const x of [-999, -120, -7, 0, 7, 120, 999]) {
          for (const y of [-999, -120, -7, 0, 7, 120, 999]) {
            const pulled = resizeBox(box, handle, { x, y }, size, even, 10);
            expect(inside(pulled)).toBe(true);
            expect(Math.min(pulled.width, pulled.height)).toBeGreaterThanOrEqual(10);
            if (even) expect(pulled.width).toBe(pulled.height);
          }
        }
      }
    }
  });

  it("should hold the opposite corner of an even box still", () => {
    expect(resizeBox(box, "nw", { x: -20, y: 5 }, size, true, 10)).toEqual({ x: 80, y: 30, width: 120, height: 120 });
  });
});

describe("two fingers", () => {
  it("should size the box around its middle and move it with them", () => {
    expect(pinchBox(box, 1.5, { x: 10, y: 5 }, size, false, 10)).toEqual({ x: 85, y: 30, width: 150, height: 150 });
  });

  it("should stay in the picture and above the least size however they move", () => {
    for (const even of [true, false]) {
      for (const factor of [0.001, 0.5, 1, 3, 50]) {
        for (const by of [{ x: 0, y: 0 }, { x: 999, y: -999 }, { x: -999, y: 999 }]) {
          const pinched = pinchBox(box, factor, by, size, even, 10);
          expect(inside(pinched)).toBe(true);
          expect(Math.min(pinched.width, pinched.height)).toBeGreaterThanOrEqual(10);
          if (even) expect(pinched.width).toBe(pinched.height);
        }
      }
    }
  });
});

describe("a cut", () => {
  const drawn = { shape: "freehand" as const, points: [{ x: 10, y: 20 }, { x: 110, y: 40 }, { x: 60, y: 90 }] };

  it("should show the part its shape covers", () => {
    expect(cutBounds({ shape: "whole" }, size)).toEqual({ x: 0, y: 0, width: 400, height: 200 });
    expect(cutBounds({ shape: "ellipse", box }, size)).toEqual(box);
    expect(cutBounds(drawn, size)).toEqual({ x: 10, y: 20, width: 100, height: 70 });
  });

  it("should close a drawn outline, and draw none from a tap", () => {
    expect(cutPath(drawn, size)).toBe("M35 55Q10 20 60 30Q110 40 85 65Q60 90 35 55Z");
    expect(cutPath({ shape: "freehand", points: [{ x: 1, y: 1 }] }, size)).toBe("");
  });

  it("should be refused when a side is too small, before or after scaling", () => {
    const limits = { max_edge: 512, min_edge: 16 };
    const wide = { width: 8000, height: 200 };
    expect(isLargeEnough(drawn, size, limits)).toBe(true);
    expect(isLargeEnough({ shape: "rectangle", box: { ...box, height: 15 } }, size, limits)).toBe(false);
    expect(isLargeEnough({ shape: "whole" }, wide, limits)).toBe(false);
    expect(isLargeEnough({ shape: "freehand", points: [] }, size, limits)).toBe(false);
  });

  it("should draw the system's picture in place of the original for an automatic cut, over the subject only", () => {
    const calls: unknown[][] = [];
    const record = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
    const ctx = { canvas: { width: 50, height: 25 }, save: vi.fn(), restore: vi.fn(), clip: record("clip"),
      scale: record("scale"), translate: record("translate"), drawImage: record("draw") } as unknown as CanvasRenderingContext2D;
    const original = new Image();
    const picture = new Image();
    drawCut(ctx, original, { shape: "auto", picture, box: { x: 100, y: 50, width: 100, height: 50 } }, size);
    expect(calls.map(([name]) => name)).toEqual(["scale", "translate", "draw"]);
    expect(calls[1]).toEqual(["translate", -100, -50]);
    expect(calls[2][1]).toBe(picture);
  });
});
