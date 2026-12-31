/** Draws an edited photo: the same code for the screen and for the file, so that what is seen is what arrives. */

import { cropView, pictureView, strokePath, type Edit, type Item, type Label, type Matrix, type Size, type Stroke } from "./photoEdit";

export const MARKER_ALPHA = 0.45;
const LINE_HEIGHT = 1.25;
/** Room around the letters on a backdrop, as a part of their height. */
const PADDING = { x: 0.45, y: 0.22 };

let family = "";
/** The app's own letters, which a canvas has to be told by name. */
function fontFamily(): string {
  family ||= getComputedStyle(document.body).fontFamily || "sans-serif";
  return family;
}

const fontOf = (label: Label) => `600 ${label.size}px ${fontFamily()}`;

/** Lines as they break at the label's width. A word longer than that breaks inside. */
export function wrapLines(text: string, most: number, widthOf: (part: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    // Each word with the spaces behind it.
    for (const word of paragraph.match(/\S+\s*|\s+/g) ?? []) {
      if (widthOf((line + word).trimEnd()) <= most) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = "";
      for (const letter of word) {
        if (line && widthOf(line + letter) > most) {
          lines.push(line);
          line = "";
        }
        line += letter;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

type Ruler = Pick<CanvasRenderingContext2D, "measureText"> & { font: string };
let ruler: Ruler | null = null;
const rulerOf = (): Ruler => (ruler ??= document.createElement("canvas").getContext("2d") ?? { font: "", measureText: (t) => ({ width: t.length * 10 }) as TextMetrics });

/** The lines of a text and the room they take, without its scale. */
export function layOut(label: Label): Size & { lines: { text: string; width: number }[] } {
  const by = rulerOf();
  by.font = fontOf(label);
  const lines = wrapLines(label.text, label.wrap, (part) => by.measureText(part).width).map((text) => ({ text, width: by.measureText(text).width }));
  return {
    lines,
    width: Math.max(...lines.map((l) => l.width), 1) + label.size * PADDING.x * 2,
    height: lines.length * label.size * LINE_HEIGHT + label.size * PADDING.y * 2,
  };
}

/** Whether light or dark letters are read on a colour, "#rrggbb". */
export function readableOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? "#000000" : "#ffffff";
}

function paintStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[]) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const stroke of strokes) {
    ctx.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
    ctx.globalAlpha = stroke.tool === "marker" ? MARKER_ALPHA : 1;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.stroke(new Path2D(strokePath(stroke.points)));
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
}

/** Around the middle. */
function fillRound(ctx: CanvasRenderingContext2D, width: number, height: number, radius: number) {
  const right = width / 2, bottom = height / 2;
  ctx.beginPath();
  ctx.moveTo(0, -bottom);
  ctx.arcTo(right, -bottom, right, bottom, radius);
  ctx.arcTo(right, bottom, -right, bottom, radius);
  ctx.arcTo(-right, bottom, -right, -bottom, radius);
  ctx.arcTo(-right, -bottom, right, -bottom, radius);
  ctx.closePath();
  ctx.fill();
}

function paintLabel(ctx: CanvasRenderingContext2D, label: Label) {
  const { lines, width, height } = layOut(label);
  const pad = { x: label.size * PADDING.x, y: label.size * PADDING.y };
  if (label.backdrop !== "none") {
    ctx.globalAlpha = label.backdrop === "soft" ? 0.55 : 1;
    ctx.fillStyle = label.backdrop === "soft" ? (readableOn(label.color) === "#ffffff" ? "#ffffff" : "#000000") : label.color;
    fillRound(ctx, width, height, label.size * 0.3);
    ctx.globalAlpha = 1;
  }
  ctx.font = fontOf(label);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = label.backdrop === "solid" ? readableOn(label.color) : label.color;
  lines.forEach((line, i) => {
    const room = width - pad.x * 2 - line.width;
    const x = -width / 2 + pad.x + (label.align === "center" ? room / 2 : label.align === "right" ? room : 0);
    ctx.fillText(line.text, x, -height / 2 + pad.y + (i + 0.5) * label.size * LINE_HEIGHT);
  });
}

function paintItem(ctx: CanvasRenderingContext2D, item: Item) {
  ctx.save();
  ctx.translate(item.x, item.y);
  ctx.rotate(item.turn);
  ctx.scale(item.scale, item.scale);
  if (item.kind === "stamp") ctx.drawImage(item.picture, -item.width / 2, -item.height / 2, item.width, item.height);
  else paintLabel(ctx, item);
  ctx.restore();
}

/**
 * Fills the whole canvas. `view` goes from the picture's pixels to the canvas. `sheet` is a canvas of the same kind to rub
 * out on: an eraser takes drawings away, never the photo under them. Without a source only what lies on it is drawn.
 */
export function paintPhoto(ctx: CanvasRenderingContext2D, source: CanvasImageSource | null, size: Size, edit: Edit, view: Matrix, sheet: () => HTMLCanvasElement): void {
  const { canvas } = ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  if (source) {
    ctx.setTransform(...pictureView(edit.look, size, view));
    ctx.drawImage(source, 0, 0, size.width, size.height);
  }

  ctx.setTransform(...view);
  if (edit.strokes.some((s) => s.tool === "eraser")) {
    const over = sheet();
    over.width = canvas.width;
    over.height = canvas.height;
    const on = over.getContext("2d");
    if (on) {
      on.setTransform(...view);
      paintStrokes(on, edit.strokes);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(over, 0, 0);
      ctx.setTransform(...view);
    }
  } else paintStrokes(ctx, edit.strokes);
  for (const item of edit.items) paintItem(ctx, item);
}

/** Draws the finished photo on a canvas of its own size. */
export function paintFinished(source: CanvasImageSource | null, size: Size, edit: Edit, scale: number): HTMLCanvasElement {
  const { crop } = edit.look;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(crop.width * scale));
  canvas.height = Math.max(1, Math.round(crop.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  paintPhoto(ctx, source, size, edit, cropView(edit.look, size, scale), () => document.createElement("canvas"));
  return canvas;
}
