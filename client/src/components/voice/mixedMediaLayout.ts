import { createContext, type CSSProperties } from "react";
import type { SplitDirection } from "./useSplitDirection";

// The same participant can have both a share and a camera.
export const cameraSlot = (id: string) => `camera:${id}` as const;
export const shareSlot = (id: string) => `share:${id}` as const;
export type Slot = ReturnType<typeof cameraSlot | typeof shareSlot>;

type Rect = { x: number; y: number; w: number; h: number };
type Divider = Rect & { span: number; path: string; direction: SplitDirection };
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
export function mixedMediaLayout(slots: Slot[], direction: SplitDirection, split: MediaSplit = {}) {
  const areas = new Map<Slot, Rect>();
  const handles: Divider[] = [];

  function divide(items: Slot[], rect: Rect, axis: SplitDirection, path: string) {
    if (items.length === 1) {
      areas.set(items[0], rect);
      return;
    }
    const horizontal = axis === "horizontal";
    const ratio = split.ratios?.[path] ?? 0.5;
    const count = path === "root" && split.primary ? 1 : Math.floor(items.length / 2);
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
    handles.push({ ...end, span: horizontal ? w : h, w: horizontal ? 0 : w, h: horizontal ? h : 0, path, direction: axis });
    divide(first, start, next, path + "0");
    divide(second, end, next, path + "1");
  }
  if (slots.length > 1) divide(slots, { x: 0, y: 0, w: 1, h: 1 }, direction, "root");
  return { areas, handles };
}
