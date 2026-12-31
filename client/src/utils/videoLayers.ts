/** What the phone has to do to make the video that the editor shows. */

import { discardFile } from "../native/shotCamera";
import { VideoEdit, type PhoneVideo, type VideoFacts, type VideoJob, type VideoLayer } from "../native/videoEdit";
import { Stopped } from "../native/videoTurns";
import type { StickerFrames } from "../stores/photoSessionStore";
import { getCapacitorPlatform } from "./constants";
import { apply, cropView, layersOf, pictureView, turnOf, type Edit, type Matrix, type Stamp } from "./photoEdit";
import { paintFinished } from "./photoPaint";
import type { VideoPlan } from "./videoPlan";

/** No sticker is larger. */
const MOST_FRAME = 512;

/** What Chromium has to open an animated picture with. Not in TypeScript's own list yet, and not in Safari. */
type FrameDecoder = {
  completed: Promise<void>;
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode: (options: { frameIndex: number }) => Promise<{ image: CanvasImageSource & { duration: number | null; displayWidth: number; displayHeight: number; close: () => void } }>;
  close: () => void;
};
type FrameDecoderClass = new (options: { data: ArrayBuffer; type: string }) => FrameDecoder;

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("could not read a picture"));
    reader.readAsDataURL(blob);
  });
}

function blobOf(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("could not pack a picture"))), type, quality));
}

/** The finished video has no more pictures a second. */
const FRAMES_PER_SECOND = 30;

/**
 * Which frames a video can show at all, and for how long. Players take a frame that says less than 11 ms for one of a tenth
 * of a second.
 */
export function frameTimer() {
  let start = 0, shownSlot = -1, shownFrom = 0;
  return {
    /** Null for a frame that no picture of the video falls on; else how long the one shown before it stood. */
    next(durationMs: number): { beforeMs: number } | null {
      const slot = Math.round((start * FRAMES_PER_SECOND) / 1000);
      const from = start;
      start += durationMs < 11 ? 100 : durationMs;
      if (slot === shownSlot) return null;
      const beforeMs = Math.round(from) - Math.round(shownFrom);
      shownSlot = slot;
      shownFrom = from;
      return { beforeMs };
    },
    /** How long the last one stands. */
    end: () => Math.round(start) - Math.round(shownFrom),
  };
}

/**
 * Android has no way to read an animated picture frame by frame; its web view does. The frames go over one by one into a
 * file of the phone: together they would not fit its memory.
 */
async function framesOf(file: Blob, signal: AbortSignal): Promise<string> {
  const Decoder = (globalThis as { ImageDecoder?: FrameDecoderClass }).ImageDecoder;
  if (!Decoder) throw new Error("no decoder for animated pictures");
  const decoder = new Decoder({ data: await file.arrayBuffer(), type: file.type });
  let path: string | undefined;
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    const timer = frameTimer();
    let shown: Blob | null = null;
    const keep = async (picture: Blob, ms: number) => {
      ({ path } = await VideoEdit.addFrame({ path, data: await base64Of(picture), ms }));
    };
    for (let i = 0; i < (decoder.tracks.selectedTrack?.frameCount ?? 0); i++) {
      if (signal.aborted) throw new Stopped();
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        const step = timer.next((image.duration ?? 0) / 1000);
        if (!step) continue;
        if (shown) await keep(shown, step.beforeMs);
        const less = Math.min(1, MOST_FRAME / Math.max(image.displayWidth, image.displayHeight));
        const width = Math.max(1, Math.round(image.displayWidth * less)), height = Math.max(1, Math.round(image.displayHeight * less));
        if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0, width, height);
        shown = await blobOf(canvas, "image/webp", 0.92);
      } finally {
        image.close();
      }
    }
    if (!shown) throw new Error("an animated picture without frames");
    await keep(shown, timer.end());
    return path!; // kept at least once
  } catch (err) {
    if (path) discardFile(path);
    throw err;
  } finally {
    decoder.close();
  }
}

/** Made once for all of a sticker's places and every try. */
function framesOnce(file: Blob, { frames, signal }: Making): Promise<string> {
  const known = frames.get(file);
  if (known) return known;
  const made = framesOf(file, signal);
  // At once when it is stopped: the next try must not wait for one that is ending.
  const forget = () => { if (frames.get(file) === made) frames.delete(file); };
  signal.addEventListener("abort", forget, { once: true });
  frames.set(file, made);
  made.then(() => signal.removeEventListener("abort", forget), forget);
  return made;
}

type Making = { frames: StickerFrames; signal: AbortSignal };

async function movingLayer(stamp: Stamp & { moving: Blob }, edit: Edit, view: Matrix, scale: number, making: Making): Promise<VideoLayer> {
  const width = stamp.width * stamp.scale * scale, height = stamp.height * stamp.scale * scale;
  const place = { ...apply(view, stamp), width, height, turn: stamp.turn + turnOf(edit.look) };
  if (getCapacitorPlatform() === "ios") return { ...place, data: await base64Of(stamp.moving) };
  return { ...place, frames: await framesOnce(stamp.moving, making) };
}

async function stillLayer(canvas: HTMLCanvasElement): Promise<string> {
  const picture = await blobOf(canvas, "image/png");
  // As in photoFile.ts: not whenever the page cleans up.
  canvas.width = canvas.height = 0;
  return base64Of(picture);
}

/** The whole job. The look, the layers and the size are those of the plan, whose sides are even. */
export async function videoJob(video: PhoneVideo, facts: VideoFacts, edit: Edit, plan: VideoPlan, making: Making): Promise<VideoJob> {
  const size = { width: facts.width, height: facts.height };
  const { crop } = edit.look;
  const scale = plan.width / crop.width;
  const view = cropView(edit.look, size, scale);
  // The last pixel of an even side: stretched, so that no line of nothing is left at the edge.
  const matrix = pictureView(edit.look, size, view);
  const stretch = plan.height / (crop.height * scale);
  const layers: VideoLayer[] = [];
  for (const layer of layersOf(edit)) {
    layers.push("moving" in layer ? await movingLayer(layer.moving, edit, view, scale, making)
      : { data: await stillLayer(paintFinished(null, size, layer.still, scale)) });
  }
  return {
    path: video.path, startMs: edit.clip?.startMs ?? 0, endMs: edit.clip?.endMs ?? facts.durationMs,
    sound: facts.hasSound && !edit.clip?.isMuted, sourceWidth: size.width, sourceHeight: size.height,
    matrix: matrix.map((n, i) => (i % 2 ? n * stretch : n)), width: plan.width, height: plan.height,
    videoBits: plan.videoBits, audioBits: plan.audioBits || 64_000, layers,
  };
}
