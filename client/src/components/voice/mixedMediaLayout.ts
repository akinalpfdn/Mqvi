import { createContext, type CSSProperties } from "react";
import type { SplitDirection } from "./useSplitDirection";

// The same participant can have both a share and a camera.
export const cameraSlot = (id: string) => `camera:${id}` as const;
export const shareSlot = (id: string) => `share:${id}` as const;
export type Slot = ReturnType<typeof cameraSlot | typeof shareSlot>;

type Rect = { x: number; y: number; w: number; h: number };
type Divider = Rect & { span: number; path: string; direction: SplitDirection; lower: number; upper: number };
export type MediaSize = { width: number; height: number; gap: number; touch?: boolean };
export const ShareLayoutContext = createContext(new Map<Slot, Rect>());

export function mediaStyle(rect?: Rect): CSSProperties | undefined {
  if (!rect) return;
  const style: CSSProperties & Record<`--media-${string}`, number> = {
    "--media-x": rect.x, "--media-y": rect.y, "--media-w": rect.w, "--media-h": rect.h,
  };
  return style;
}

export type MediaSplit = {
  direction?: SplitDirection;
  reversed?: boolean;
  primary?: boolean;
  ratios?: Record<string, number>;
  slots?: Slot[];
};

/** Split the same unit rectangle for both native clipping parents. Every branch
 * gets a divider, so a T has two handles and a four-way grid has three. */
export function mixedMediaLayout(slots: Slot[], direction: SplitDirection, split: MediaSplit = {}, size?: MediaSize) {
  const areas = new Map<Slot, Rect>();
  const handles: Divider[] = [];
  const gap = size?.gap ?? 0;

  function partition(length: number, root: boolean) {
    return root && split.primary ? 1 : Math.floor(length / 2);
  }

  // Each leaf includes one trailing gutter, just like the CSS rectangles.
  // Allow a row of actions plus the layout buttons above it on a short tile.
  const limits = new Map<string, [number, number]>();
  function measure(length: number, horizontal: boolean, path: string): { w: number; h: number } {
    if (length <= 1) return { w: (size?.touch ? 192 : 144) + gap, h: 104 + gap };
    const count = partition(length, path === "root");
    const first = path === "root" && split.reversed ? length - count : count;
    const a = measure(first, !horizontal, path + "0");
    const b = measure(length - first, !horizontal, path + "1");
    limits.set(path, horizontal ? [a.w, b.w] : [a.h, b.h]);
    return horizontal ? { w: a.w + b.w, h: Math.max(a.h, b.h) } : { w: Math.max(a.w, b.w), h: a.h + b.h };
  }
  const minimum = measure(slots.length, direction === "horizontal", "root");

  function divide(items: Slot[], rect: Rect, axis: SplitDirection, path: string) {
    if (items.length === 1) {
      areas.set(items[0], rect);
      return;
    }
    const horizontal = axis === "horizontal";
    const span = horizontal ? rect.w : rect.h;
    const extent = horizontal ? size?.width : size?.height;
    const total = horizontal ? minimum.w : minimum.h;
    const pixels = extent ? Math.max(total, extent + gap) * span : Infinity;
    const [before, after] = limits.get(path) ?? [0, 0];
    // A primary beside many tiles may need less than 20% at minimum width.
    const lower = Math.max(Math.min(0.2, 1 - after / pixels), before / pixels);
    const upper = Math.max(lower, Math.min(0.8, 1 - after / pixels));
    const ratio = Math.max(lower, Math.min(upper, split.ratios?.[path] ?? 0.5));
    const count = partition(items.length, path === "root");
    let first = items.slice(0, count);
    let second = items.slice(count);
    // Read a 2x2 left to right even when the main divider runs down the middle.
    if (horizontal && count === 2 && items.length === 4) {
      first = [items[0], items[2]];
      second = [items[1], items[3]];
    }
    if (path === "root" && split.reversed) [first, second] = [second, first];

    const { x, y, w, h } = rect;
    const next = horizontal ? "vertical" : "horizontal";
    const start = horizontal ? { ...rect, w: w * ratio } : { ...rect, h: h * ratio };
    const end = horizontal ? { ...rect, x: x + start.w, w: w - start.w }
      : { ...rect, y: y + start.h, h: h - start.h };
    handles.push({ ...end, span, lower, upper, w: horizontal ? 0 : w, h: horizontal ? h : 0, path, direction: axis });
    divide(first, start, next, path + "0");
    divide(second, end, next, path + "1");
  }
  if (slots.length > 1) divide(slots, { x: 0, y: 0, w: 1, h: 1 }, direction, "root");
  return { areas, handles, minWidth: minimum.w - gap, minHeight: minimum.h - gap };
}
