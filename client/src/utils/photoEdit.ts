/**
 * What the user does to a photo, kept beside it until it is sent. Everything is in the pixels of the upright picture, so
 * cropping or turning it later takes drawings, text and stickers along.
 */

import type { Box, Handle, Point, Size } from "./stickerCut";

/** How much of the picture is shown, and which way round. The middle and the size are in the turned picture, from its middle. */
export type Crop = { x: number; y: number; width: number; height: number };
export type Look = {
  /** Quarter turns clockwise, and the fine turn on top in degrees. */
  quarter: number;
  angle: number;
  /** The picture alone; what was put on it is moved to the other side but stays readable. */
  mirrored: boolean;
  crop: Crop;
};

export type Tool = "pen" | "marker" | "eraser";
export type Stroke = { tool: Tool; color: string; width: number; points: Point[] };

type Placed = { id: number; /** Its middle. */ x: number; y: number; scale: number; /** Clockwise, in radians. */ turn: number };
export type Align = "left" | "center" | "right";
export type Backdrop = "none" | "solid" | "soft";
export type Label = Placed & {
  kind: "text"; text: string; color: string; backdrop: Backdrop; align: Align;
  /** Height of the letters, and where a line has to break. */
  size: number; wrap: number;
};
export type Stamp = Placed & {
  kind: "stamp"; picture: CanvasImageSource; width: number; height: number;
  /** An animated sticker's own file. It moves on a video; on a photo it stands still. */
  moving?: Blob;
};
export type Item = Label | Stamp;

/** What stays of a video, in milliseconds. */
export type Clip = { startMs: number; endMs: number; isMuted: boolean };

export type Edit = { look: Look; strokes: Stroke[]; items: Item[]; /** Null for a photo, and for a video that is kept whole. */ clip: Clip | null };

/** a c e / b d f, as a canvas takes it. */
export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

const EPSILON = 1e-6;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

// ─── Matrices ───

/** First `m`, then `then`. */
export function chain(m: Matrix, then: Matrix): Matrix {
  const [a, b, c, d, e, f] = m;
  const [A, B, C, D, E, F] = then;
  return [A * a + C * b, B * a + D * b, A * c + C * d, B * c + D * d, A * e + C * f + E, B * e + D * f + F];
}

export function invert([a, b, c, d, e, f]: Matrix): Matrix {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

const move = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];
const grow = (by: number): Matrix => [by, 0, 0, by, 0, 0];
const rotate = (by: number): Matrix => [Math.cos(by), Math.sin(by), -Math.sin(by), Math.cos(by), 0, 0];

// ─── Look ───

export const turnOf = (look: Look) => ((look.quarter * 90 + look.angle) * Math.PI) / 180;

export function untouched(size: Size): Edit {
  return { look: { quarter: 0, angle: 0, mirrored: false, crop: { x: 0, y: 0, ...size } }, strokes: [], items: [], clip: null };
}

export function isUntouched(edit: Edit, size: Size): boolean {
  const { quarter, angle, mirrored, crop } = edit.look;
  return !edit.strokes.length && !edit.items.length && !edit.clip && quarter % 4 === 0 && !angle && !mirrored &&
    crop.width >= size.width - 0.5 && crop.height >= size.height - 0.5;
}

/** From the picture's pixels to a canvas that shows the crop at `scale`. */
export function cropView(look: Look, size: Size, scale: number): Matrix {
  const { crop } = look;
  return chain(turnedView(look, size), chain(move(crop.width / 2 - crop.x, crop.height / 2 - crop.y), grow(scale)));
}

/** From the picture's pixels to the turned picture, counted from its middle: what a crop is measured in. */
export function turnedView(look: Pick<Look, "quarter" | "angle">, size: Size): Matrix {
  return chain(move(-size.width / 2, -size.height / 2), rotate(((look.quarter * 90 + look.angle) * Math.PI) / 180));
}

/** The room the whole turned picture takes. */
export function turnedSize(size: Size, turn: number): Size {
  const cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn));
  return { width: size.width * cos + size.height * sin, height: size.width * sin + size.height * cos };
}

/** How far the crop reaches in the picture's own directions, and where its middle is there. */
function reach(crop: Crop, turn: number) {
  const { width, height } = turnedSize(crop, turn);
  const cos = Math.cos(turn), sin = Math.sin(turn);
  return { width, height, x: crop.x * cos + crop.y * sin, y: -crop.x * sin + crop.y * cos };
}

/** Whether no corner of the crop hangs over the edge of the picture. */
export function isInside(crop: Crop, size: Size, turn: number): boolean {
  const { width, height, x, y } = reach(crop, turn);
  return Math.abs(x) + width / 2 <= size.width / 2 + EPSILON * size.width && Math.abs(y) + height / 2 <= size.height / 2 + EPSILON * size.height;
}

/** The nearest crop of the same shape that has picture everywhere: no larger, and moved as little as it takes. */
export function fitCrop(crop: Crop, size: Size, turn: number): Crop {
  const before = reach(crop, turn);
  const by = Math.min(1, size.width / before.width, size.height / before.height);
  const small = { ...crop, width: crop.width * by, height: crop.height * by };
  const { width, height, x, y } = reach(small, turn);
  const at = {
    x: clamp(x, -(size.width - width) / 2, (size.width - width) / 2),
    y: clamp(y, -(size.height - height) / 2, (size.height - height) / 2),
  };
  const cos = Math.cos(turn), sin = Math.sin(turn);
  return { ...small, x: at.x * cos - at.y * sin, y: at.x * sin + at.y * cos };
}

/** The largest crop of a shape around the same middle. `ratio` is width by height; null keeps the turned picture's own. */
export function cropOfRatio(ratio: number | null, look: Look, size: Size): Crop {
  const turn = turnOf(look);
  const upright = look.quarter % 2 ? { width: size.height, height: size.width } : size;
  const wanted = ratio ?? upright.width / upright.height;
  const width = Math.max(size.width, size.height) * 2;
  return fitCrop({ x: 0, y: 0, width, height: width / wanted }, size, turn);
}

/** Goes from one crop towards another as far as there is picture. */
function towards(from: Crop, to: Crop, size: Size, turn: number): Crop {
  const at = (part: number): Crop => ({
    x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part,
    width: from.width + (to.width - from.width) * part, height: from.height + (to.height - from.height) * part,
  });
  if (isInside(to, size, turn)) return to;
  let low = 0, high = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (isInside(at(middle), size, turn)) low = middle;
    else high = middle;
  }
  return at(low);
}

/** Sideways and up are tried apart, so that a crop at the edge still slides along it. */
export function moveCrop(crop: Crop, by: Point, size: Size, turn: number): Crop {
  const aside = towards(crop, { ...crop, x: crop.x + by.x }, size, turn);
  return towards(aside, { ...aside, y: aside.y + by.y }, size, turn);
}

/** Pulls a side or a corner; the opposite one holds still. With a ratio the shape stays. */
export function resizeCrop(crop: Crop, handle: Handle, by: Point, ratio: number | null, size: Size, turn: number, least: number): Crop {
  const right = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const down = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  let width = Math.max(least, crop.width + by.x * right);
  let height = Math.max(least, crop.height + by.y * down);
  if (ratio) {
    // The pull that asks for more leads.
    if (!down || (right && width / ratio > height)) height = width / ratio;
    else width = height * ratio;
    const short = Math.min(width, height);
    if (short < least) { width *= least / short; height *= least / short; }
  }
  const to = { x: crop.x + ((width - crop.width) / 2) * right, y: crop.y + ((height - crop.height) / 2) * down, width, height };
  return towards(crop, to, size, turn);
}

/** Another quarter clockwise. The crop turns with the picture. */
export function quarterTurn(look: Look): Look {
  const { crop } = look;
  return { ...look, quarter: (look.quarter + 1) % 4, crop: { x: -crop.y, y: crop.x, width: crop.height, height: crop.width } };
}

export function straighten(look: Look, angle: number, size: Size): Look {
  const next = { ...look, angle };
  return { ...next, crop: fitCrop(look.crop, size, turnOf(next)) };
}

/** Left and right as they are seen now, whichever way the picture was turned. */
export function mirror(edit: Edit, size: Size): Edit {
  const { look } = edit;
  const turnBefore = turnOf(look);
  // Seen from the picture itself a mirror after a turn is a mirror before the opposite turn.
  const next: Look = { ...look, quarter: (4 - look.quarter) % 4, angle: look.angle ? -look.angle : 0, mirrored: !look.mirrored, crop: { ...look.crop, x: -look.crop.x } };
  const over = (p: Point): Point => ({ x: size.width - p.x, y: p.y });
  return {
    ...edit,
    look: next,
    strokes: edit.strokes.map((s) => ({ ...s, points: s.points.map(over) })),
    // Seen at angle `seen` before, it is seen at the opposite one now: a tilt leans the other way, upright stays upright.
    items: edit.items.map((item) => {
      const seen = item.turn + turnBefore;
      return { ...item, ...over(item), turn: -seen - turnOf(next) };
    }),
  };
}

/** Another look for what the edit is by now. Things on the picture change sides with it. */
export function withLook(edit: Edit, look: Look, size: Size): Edit {
  return { ...(edit.look.mirrored === look.mirrored ? edit : mirror(edit, size)), look };
}

// ─── What is put on the picture ───

export type Layer = { still: Edit } | { moving: Stamp & { moving: Blob } };

const isMoving = (item: Item): item is Stamp & { moving: Blob } => item.kind === "stamp" && !!item.moving;

/** What lies on a video, from the bottom up: pictures that stand still, and between them the stickers that move. */
export function layersOf(edit: Edit): Layer[] {
  const layers: Layer[] = [];
  let still: Edit = { ...edit, items: [] };
  const close = () => { if (still.strokes.length || still.items.length) layers.push({ still }); };
  for (const item of edit.items) {
    if (isMoving(item)) {
      close();
      layers.push({ moving: item });
      still = { ...edit, strokes: [], items: [] };
    } else still.items.push(item);
  }
  close();
  return layers;
}

/** From a stamp's own pixels, counted from its top left, to where the picture goes by `view`. */
export function stampView(stamp: Stamp, view: Matrix): Matrix {
  return chain(move(-stamp.width / 2, -stamp.height / 2), chain(grow(stamp.scale), chain(rotate(stamp.turn), chain(move(stamp.x, stamp.y), view))));
}

/** With the picture itself mirrored, where the look says so. */
export const pictureView = (look: Look, size: Size, view: Matrix): Matrix => (look.mirrored ? chain([-1, 0, 0, 1, size.width, 0], view) : view);

/** Half its size on the picture, unturned. */
export function halfOf(item: Item, measure: (label: Label) => Size): Size {
  const { width, height } = item.kind === "stamp" ? item : measure(item);
  return { width: (width * item.scale) / 2, height: (height * item.scale) / 2 };
}

/** The topmost item under a finger. `slack` is added all around. */
export function itemAt(items: Item[], at: Point, slack: number, measure: (label: Label) => Size): Item | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const half = halfOf(item, measure);
    const local = apply(rotate(-item.turn), { x: at.x - item.x, y: at.y - item.y });
    if (Math.abs(local.x) <= half.width + slack && Math.abs(local.y) <= half.height + slack) return item;
  }
  return null;
}

/** Two fingers: turned, grown and moved so that what was under them stays under them. */
export function pinchItem<T extends Item>(item: T, from: [Point, Point], to: [Point, Point], limits: { least: number; most: number }): T {
  const span = ([a, b]: [Point, Point]) => ({ x: b.x - a.x, y: b.y - a.y });
  const before = span(from), after = span(to);
  const by = Math.hypot(after.x, after.y) / Math.max(1, Math.hypot(before.x, before.y));
  const scale = clamp(item.scale * by, limits.least, limits.most);
  const turn = Math.atan2(after.y, after.x) - Math.atan2(before.y, before.x);
  const middle = ([a, b]: [Point, Point]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const m0 = middle(from), m1 = middle(to);
  const arm = apply(chain(rotate(turn), grow(scale / item.scale)), { x: item.x - m0.x, y: item.y - m0.y });
  return { ...item, scale, turn: item.turn + turn, x: m1.x + arm.x, y: m1.y + arm.y };
}

/** A line as a path that is round at the points a hand set. */
export function strokePath(points: Point[]): string {
  const [first, ...rest] = points;
  if (!first) return "";
  // A dot is a line to itself: the round end makes it one.
  if (!rest.length) return `M${first.x} ${first.y}L${first.x} ${first.y}`;
  let path = `M${first.x} ${first.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], next = points[i + 1];
    path += `Q${p.x} ${p.y} ${(p.x + next.x) / 2} ${(p.y + next.y) / 2}`;
  }
  const last = points[points.length - 1];
  return `${path}L${last.x} ${last.y}`;
}

// ─── Undo ───

export type History = { past: Edit[]; now: Edit; future: Edit[] };

export const begin = (now: Edit): History => ({ past: [], now, future: [] });
export const commit = (history: History, now: Edit): History =>
  now === history.now ? history : { past: [...history.past, history.now], now, future: [] };

export function undo({ past, now, future }: History): History {
  const before = past.at(-1);
  return before ? { past: past.slice(0, -1), now: before, future: [now, ...future] } : { past, now, future };
}

export function redo({ past, now, future }: History): History {
  const [next, ...rest] = future;
  return next ? { past: [...past, now], now: next, future: rest } : { past, now, future };
}

export type { Box, Handle, Point, Size };
