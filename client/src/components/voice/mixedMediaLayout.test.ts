import { describe, expect, it } from "vitest";
import { cameraSlot, mixedMediaLayout, shareSlot } from "./mixedMediaLayout";

describe("joint camera and screen layout", () => {
  const a = cameraSlot("a");
  const b = shareSlot("a");
  const c = shareSlot("b");
  const d = cameraSlot("b");

  it.each(["horizontal", "vertical"] as const)("reserves pixels for nested %s dividers as the viewport shrinks", (direction) => {
    for (const width of [1000, 340]) {
      const size = { width, height: 430, gap: 16 };
      const layout = mixedMediaLayout([a, b, c, d], direction,
        { primary: true, ratios: { root: 0.8, root1: 0.2, root11: 0.2 } }, size);
      for (const rect of layout.areas.values()) {
        expect(rect.w * (Math.max(size.width, layout.minWidth) + size.gap) - size.gap).toBeGreaterThanOrEqual(143.99);
        expect(rect.h * (Math.max(size.height, layout.minHeight) + size.gap) - size.gap).toBeGreaterThanOrEqual(103.99);
      }
    }
  });

  it("leaves space for touch controls even when the panel is dragged towards the edge", () => {
    const { areas } = mixedMediaLayout([a, b], "horizontal", { ratios: { root: 0.8 } },
      { width: 500, height: 400, gap: 28, touch: true });
    expect((areas.get(b)?.w ?? 0) * 528 - 28).toBeGreaterThanOrEqual(191.99);
  });

  it("places three panels in a T and four in reading order without merging a user's feeds", () => {
    const trio = mixedMediaLayout([a, b, c], "horizontal");
    expect(trio.areas.get(a)).toEqual({ x: 0, y: 0, w: 0.5, h: 1 });
    expect(trio.areas.get(c)).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    const grid = mixedMediaLayout([a, b, c, d], "horizontal");
    expect([a, b, c, d].map((slot) => grid.areas.get(slot))).toEqual([
      { x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 },
      { x: 0, y: 0.5, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
    ]);
  });

  it("resizes only the selected branch and gives a dropped panel a full edge", () => {
    const items = [a, b, c, d];
    const { areas } = mixedMediaLayout(items, "horizontal", { ratios: { root: 0.6, root1: 0.3 } });
    expect(areas.get(a)).toMatchObject({ w: 0.6, h: 0.5 });
    expect(areas.get(d)).toMatchObject({ x: 0.6, y: 0.3, h: 0.7 });
    const focused = mixedMediaLayout(items, "vertical", { primary: true, reversed: true });
    expect(focused.areas.get(a)).toEqual({ x: 0, y: 0.5, w: 1, h: 0.5 });
  });

  it.each(["horizontal", "vertical"] as const)("fills every %s layout without overlap", (direction) => {
    for (let count = 2; count <= 16; count++) {
      const slots = Array.from({ length: count }, (_, i) => shareSlot(String(i)));
      const { areas, handles } = mixedMediaLayout(slots, direction);
      expect(handles).toHaveLength(count - 1);
      const rects = [...areas.values()];
      expect(rects.reduce((total, r) => total + r.w * r.h, 0)).toBe(1);
      for (const r of rects) {
        expect(r.x + r.w).toBeLessThanOrEqual(1);
        expect(r.y + r.h).toBeLessThanOrEqual(1);
        expect(rects.filter((s) => r.x < s.x + s.w && s.x < r.x + r.w &&
          r.y < s.y + s.h && s.y < r.y + r.h)).toEqual([r]);
      }
    }
  });
});
