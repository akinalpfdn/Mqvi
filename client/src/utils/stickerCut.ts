/** The part of a picture that becomes a sticker. Everything here is in the picture's own pixels. */

import { fitWithin } from "./imageEncoding";

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Box = Point & Size;

/** Shapes drawn from a box; the first two keep its sides equal. */
export type BoxShape = "square" | "circle" | "rectangle" | "ellipse";
export type Cut = { shape: "whole" } | { shape: BoxShape; box: Box } | { shape: "freehand"; points: Point[] }
  /** `picture` is the whole picture with only the subject left in it, and `box` where the subject is. */
  | { shape: "auto"; picture: CanvasImageSource; box: Box };

/** The sides of the box a handle pulls: "n", "se"... */
export type Handle = "n" | "e" | "s" | "w" | "ne" | "se" | "sw" | "nw";

export const isEven = (shape: BoxShape) => shape === "square" || shape === "circle";

/** Makes the box larger or smaller around its middle, which moves with the fingers that do it. */
export function pinchBox(box: Box, factor: number, by: Point, size: Size, even: boolean, least: number): Box {
  const fit = (side: number, most: number) => clamp(side * factor, least, most);
  const most = even ? Math.min(size.width, size.height) : 0;
  const width = fit(box.width, most || size.width);
  const height = even ? width : fit(box.height, size.height);
  const grown = { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
  return moveBox(grown, by, size);
}

/** Within the limits; the lower one wins when they cross. */
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** The first box a shape gets: nearly the whole picture, so that its handles are seen. */
export function firstBox(size: Size): Box {
  const width = size.width * 0.9;
  const height = size.height * 0.9;
  return { x: (size.width - width) / 2, y: (size.height - height) / 2, width, height };
}

/** The largest box with equal sides in the middle of this one. */
export function evenBox(box: Box): Box {
  const side = Math.min(box.width, box.height);
  return { x: box.x + (box.width - side) / 2, y: box.y + (box.height - side) / 2, width: side, height: side };
}

export function moveBox(box: Box, by: Point, size: Size): Box {
  return { ...box, x: clamp(box.x + by.x, 0, size.width - box.width), y: clamp(box.y + by.y, 0, size.height - box.height) };
}

/** Pulls sides of the box, which stays in the picture and no smaller than `least`. The other sides hold still. */
export function resizeBox(box: Box, handle: Handle, by: Point, size: Size, even: boolean, least: number): Box {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const pullsLeft = handle.includes("w");
  const pullsTop = handle.includes("n");
  if (even) {
    const wanted = Math.max(box.width + (pullsLeft ? -by.x : by.x), box.height + (pullsTop ? -by.y : by.y));
    const room = Math.min(pullsLeft ? right : size.width - box.x, pullsTop ? bottom : size.height - box.y);
    const side = Math.min(room, Math.max(wanted, least));
    return { x: pullsLeft ? right - side : box.x, y: pullsTop ? bottom - side : box.y, width: side, height: side };
  }
  const x = pullsLeft ? clamp(box.x + by.x, 0, right - least) : box.x;
  const y = pullsTop ? clamp(box.y + by.y, 0, bottom - least) : box.y;
  return {
    x, y,
    width: (handle.includes("e") ? clamp(right + by.x, x + least, size.width) : right) - x,
    height: (handle.includes("s") ? clamp(bottom + by.y, y + least, size.height) : bottom) - y,
  };
}

/** The part of the picture the sticker shows. */
export function cutBounds(cut: Cut, size: Size): Box {
  if (cut.shape === "whole") return { x: 0, y: 0, ...size };
  if (cut.shape !== "freehand") return cut.box;
  const xs = cut.points.map((p) => p.x);
  const ys = cut.points.map((p) => p.y);
  if (xs.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Whether what is left is large enough on each side, once scaled into a sticker. */
export function isLargeEnough(cut: Cut, size: Size, limits: { max_edge: number; min_edge: number }): boolean {
  const bounds = cutBounds(cut, size);
  if (Math.min(bounds.width, bounds.height) < limits.min_edge) return false;
  const scaled = fitWithin(bounds.width, bounds.height, limits.max_edge, limits.max_edge);
  return Math.min(scaled.width, scaled.height) >= limits.min_edge;
}

/** The outline as an SVG path, which the screen and the canvas both draw. The automatic cut has none. */
export function cutPath(cut: Cut, size: Size): string {
  if (cut.shape === "auto") return "";
  const { x, y, width, height } = cutBounds(cut, size);
  if (cut.shape === "circle" || cut.shape === "ellipse") {
    const rx = width / 2;
    const ry = height / 2;
    return `M${x} ${y + ry}a${rx} ${ry} 0 1 1 ${width} 0a${rx} ${ry} 0 1 1 ${-width} 0Z`;
  }
  if (cut.shape !== "freehand") return `M${x} ${y}h${width}v${height}h${-width}Z`;
  const { points } = cut;
  if (points.length < 3) return "";
  // Through the middle of each step, with the drawn point as the bend: a hand's corners come out round.
  const middle = (a: Point, b: Point) => `${(a.x + b.x) / 2} ${(a.y + b.y) / 2}`;
  const last = points[points.length - 1];
  return `M${middle(last, points[0])}` +
    points.map((p, i) => `Q${p.x} ${p.y} ${middle(p, points[(i + 1) % points.length])}`).join("") + "Z";
}

/** Draws what the cut keeps over the whole canvas; the rest stays transparent. */
export function drawCut(ctx: CanvasRenderingContext2D, source: CanvasImageSource, cut: Cut, size: Size): void {
  const bounds = cutBounds(cut, size);
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.imageSmoothingQuality = "high";
  ctx.scale(width / bounds.width, height / bounds.height);
  ctx.translate(-bounds.x, -bounds.y);
  if (cut.shape !== "whole" && cut.shape !== "auto") ctx.clip(new Path2D(cutPath(cut, size)));
  ctx.drawImage(cut.shape === "auto" ? cut.picture : source, 0, 0, size.width, size.height);
  ctx.restore();
}
