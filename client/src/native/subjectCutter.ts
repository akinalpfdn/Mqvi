/**
 * Finds the subject of a picture and clears what is around it, by the phone's own system: Vision on iOS 17 and later, ML Kit
 * through Google Play services on Android. Not on the web or the desktop app.
 */

import { registerPlugin } from "@capacitor/core";
import { isCapacitor } from "../utils/constants";
import { encodeCanvas, fitWithin, hasTransparentPixels } from "../utils/imageEncoding";
import type { Box, Size } from "../utils/stickerCut";

/** `downloading`: Android fetches the model the first time, and says when it has it. */
export type CutterState = "ready" | "downloading" | "unsupported";
/** Why there is no result, as the plugins and this module name it. */
export type SubjectFailure = "none" | "downloading" | "slow" | "failed";
/** The picture with everything but the subject clear, in the same frame, and where the subject is in it. */
export type Subject = { picture: HTMLImageElement; box: Box };

type SubjectCutterPlugin = {
  availability(): Promise<{ state: CutterState }>;
  /** Base64 of an upright picture in, base64 PNG of the same size out. Rejects with a code: none, downloading, failed. */
  cut(options: { image: string }): Promise<{ image: string }>;
};

const SubjectCutter = registerPlugin<SubjectCutterPlugin>("SubjectCutter");

/** Three times a sticker's side: a subject that fills a third of the picture still comes out sharp. */
const MAX_EDGE = 1536;
/** Loading the model the first time is the slow part. */
export const CUT_TIMEOUT_MS = 20_000;
/** The subject's edges are looked for in a small copy. */
const SCAN_EDGE = 256;
/** Fainter than this is what is left of the background. */
const VISIBLE_ALPHA = 16;

export async function subjectCutterState(): Promise<CutterState> {
  if (!isCapacitor()) return "unsupported";
  try {
    return (await SubjectCutter.availability()).state;
  } catch {
    return "unsupported";
  }
}

function canvasOf(size: Size): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  return { canvas, ctx };
}

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function load(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** Where anything is left, in the picture's pixels. Null when nothing is. */
export function subjectBox(pixels: { data: Uint8ClampedArray; width: number; height: number }, size: Size): Box | null {
  let left = pixels.width, top = pixels.height, right = -1, bottom = -1;
  for (let y = 0; y < pixels.height; y++) {
    for (let x = 0; x < pixels.width; x++) {
      if (pixels.data[(y * pixels.width + x) * 4 + 3] < VISIBLE_ALPHA) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) return null;
  // A pixel more on each side: a thin edge can have vanished in the small copy.
  left = Math.max(0, left - 1);
  top = Math.max(0, top - 1);
  right = Math.min(pixels.width, right + 2);
  bottom = Math.min(pixels.height, bottom + 2);
  const scaleX = size.width / pixels.width;
  const scaleY = size.height / pixels.height;
  return { x: left * scaleX, y: top * scaleY, width: (right - left) * scaleX, height: (bottom - top) * scaleY };
}

async function cut(url: string, size: Size): Promise<Subject | SubjectFailure> {
  const small = canvasOf(fitWithin(size.width, size.height, MAX_EDGE, MAX_EDGE));
  small.ctx.drawImage(await load(url), 0, 0, small.canvas.width, small.canvas.height);
  const blob = await encodeCanvas(small.canvas, { alpha: hasTransparentPixels(small.ctx, small.canvas), quality: 0.92 });
  if (!blob) return "failed";
  const { image } = await SubjectCutter.cut({ image: await base64Of(blob) });
  const picture = await load(`data:image/png;base64,${image}`);
  const scan = canvasOf(fitWithin(size.width, size.height, SCAN_EDGE, SCAN_EDGE));
  scan.ctx.drawImage(picture, 0, 0, scan.canvas.width, scan.canvas.height);
  const box = subjectBox(scan.ctx.getImageData(0, 0, scan.canvas.width, scan.canvas.height), size);
  return box ? { picture, box } : "none";
}

/** Never throws: what went wrong is one of the failures. */
export async function findSubject(url: string, size: Size): Promise<Subject | SubjectFailure> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SubjectFailure>((resolve) => { timer = setTimeout(() => resolve("slow"), CUT_TIMEOUT_MS); });
  try {
    return await Promise.race([cut(url, size), late]);
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code === "none" || code === "downloading") return code;
    console.error("[subjectCutter] failed:", err);
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}
