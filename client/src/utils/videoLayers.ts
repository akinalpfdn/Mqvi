/** What the phone has to do to make the video that the editor shows. */

import type { PhoneVideo, VideoFacts, VideoJob, VideoLayer } from "../native/videoEdit";
import { getCapacitorPlatform } from "./constants";
import { apply, cropView, layersOf, pictureView, turnOf, type Edit, type Matrix, type Stamp } from "./photoEdit";
import { paintFinished } from "./photoPaint";
import type { VideoPlan } from "./videoPlan";

/** No sticker is larger, so neither are its frames. */
const MOST_FRAME = 512;

/** What Chromium has to open an animated picture with. Not in TypeScript's own list yet, and not in Safari. */
type FrameDecoder = {
  completed: Promise<void>;
  tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
  decode: (options: { frameIndex: number }) => Promise<{ image: CanvasImageSource & { duration: number | null; close: () => void } }>;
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

function blobOf(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("could not pack a picture"))), type));
}

/** Android has no way to read an animated picture frame by frame; its web view does. No larger than it is shown. */
async function framesOf(file: Blob, width: number, height: number): Promise<{ data: string; ms: number }[]> {
  const Decoder = (globalThis as { ImageDecoder?: FrameDecoderClass }).ImageDecoder;
  if (!Decoder) throw new Error("no decoder for animated pictures");
  const decoder = new Decoder({ data: await file.arrayBuffer(), type: file.type });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    const frames: { data: string; ms: number }[] = [];
    for (let i = 0; i < (decoder.tracks.selectedTrack?.frameCount ?? 0); i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const ms = Math.round((image.duration ?? 0) / 1000);
      image.close();
      frames.push({ data: await base64Of(await blobOf(canvas, "image/png")), ms });
    }
    if (!frames.length) throw new Error("an animated picture without frames");
    return frames;
  } finally {
    decoder.close();
  }
}

async function movingLayer(stamp: Stamp & { moving: Blob }, edit: Edit, view: Matrix, scale: number): Promise<VideoLayer> {
  const width = stamp.width * stamp.scale * scale, height = stamp.height * stamp.scale * scale;
  const place = { ...apply(view, stamp), width, height, turn: stamp.turn + turnOf(edit.look) };
  if (getCapacitorPlatform() === "ios") return { ...place, data: await base64Of(stamp.moving) };
  const less = Math.min(1, MOST_FRAME / Math.max(width, height));
  return { ...place, frames: await framesOf(stamp.moving, width * less, height * less) };
}

/** The whole job. The look, the layers and the size are those of the plan, whose sides are even. */
export async function videoJob(video: PhoneVideo, facts: VideoFacts, edit: Edit, plan: VideoPlan): Promise<VideoJob> {
  const size = { width: facts.width, height: facts.height };
  const { crop } = edit.look;
  const scale = plan.width / crop.width;
  const view = cropView(edit.look, size, scale);
  // The last pixel of an even side: stretched, so that no line of nothing is left at the edge.
  const matrix = pictureView(edit.look, size, view);
  const stretch = plan.height / (crop.height * scale);
  const layers: VideoLayer[] = [];
  for (const layer of layersOf(edit)) {
    layers.push("moving" in layer ? await movingLayer(layer.moving, edit, view, scale)
      : { data: await base64Of(await blobOf(paintFinished(null, size, layer.still, scale), "image/png")) });
  }
  return {
    path: video.path, startMs: edit.clip?.startMs ?? 0, endMs: edit.clip?.endMs ?? facts.durationMs,
    sound: facts.hasSound && !edit.clip?.isMuted, sourceWidth: size.width, sourceHeight: size.height,
    matrix: matrix.map((n, i) => (i % 2 ? n * stretch : n)), width: plan.width, height: plan.height,
    videoBits: plan.videoBits, audioBits: plan.audioBits || 64_000, layers,
  };
}
