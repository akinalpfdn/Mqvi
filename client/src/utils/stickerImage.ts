/** Turns a picked picture into what the server takes as a sticker. */

import { encodeCanvas, fitWithin } from "./imageEncoding";
import type { StickerLibrary } from "../types";

type Limits = StickerLibrary["limits"];

/** A picture to scale down is read whole first; this bounds how much. */
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

/** What to do with it: upload it as it is, frame it first, or say (as a chat text key) why it cannot be one. */
export type PickedPicture = { upload: Blob } | { frame: Blob } | { refused: string };

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

type Format = "png" | "gif" | "webp";

/** By its bytes: a file's name and type are whatever its last owner called it. */
function formatOf(bytes: Uint8Array): Format | null {
  if (ascii(bytes, 1, 3) === "PNG") return "png";
  if (/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return "gif";
  return ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP" ? "webp" : null;
}

/** More than one picture in the file. Cut or odd data counts as still: the browser and the server look at it next. */
function hasSeveralFrames(bytes: Uint8Array): boolean {
  const GLOBAL_TABLE = 10;
  const tableSize = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + tableSize(bytes[GLOBAL_TABLE]);
  const skipBlocks = () => {
    while (bytes[at]) at += bytes[at] + 1;
    at++;
  };
  let frames = 0;
  while (at < bytes.length) {
    const kind = bytes[at];
    if (kind === 0x21) {
      at += 2;
    } else if (kind === 0x2c) {
      if (++frames > 1) return true;
      at += 10 + tableSize(bytes[at + 9]) + 1;
    } else {
      return false;
    }
    skipBlocks();
  }
  return false;
}

function hasAnimationChunk(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.length; at += view.getUint32(at) + 12) {
    const name = ascii(bytes, at + 4, 4);
    if (name === "acTL") return true;
    // The animation chunk comes before the picture data, or not at all.
    if (name === "IDAT") return false;
  }
  return false;
}

export function isAnimatedPicture(bytes: Uint8Array): boolean {
  switch (formatOf(bytes)) {
    case "gif": return hasSeveralFrames(bytes);
    case "png": return hasAnimationChunk(bytes);
    case "webp": return ascii(bytes, 12, 4) === "VP8X" && (bytes[20] & 0x02) !== 0;
    default: return false;
  }
}

function decode(picture: Blob): Promise<ImageBitmap> {
  // Upright: a canvas carries no rotation mark.
  return createImageBitmap(picture, { imageOrientation: "from-image" });
}

/**
 * A moving picture goes up as it is, since a canvas keeps one frame; so does a still one that already fits, which keeps
 * its bytes and with them the one stored copy. Any other still picture has to be framed and encoded.
 */
export async function readPicture(file: Blob, limits: Limits): Promise<PickedPicture> {
  if (file.size > MAX_SOURCE_BYTES) return { refused: "stickerTooLarge" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isAnimatedPicture(bytes)) {
    return file.size > limits.max_animated_bytes ? { refused: "stickerTooLarge" } : { upload: file };
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await decode(file);
  } catch {
    return { refused: "stickerInvalidImage" };
  }
  const { width, height } = bitmap;
  bitmap.close();
  if (Math.min(width, height) < limits.min_edge) return { refused: "stickerDimensions" };
  const fits = Math.max(width, height) <= limits.max_edge && file.size <= limits.max_bytes;
  return fits && formatOf(bytes) ? { upload: file } : { frame: file };
}

/** Scales a still picture into the limits, keeping transparency. Null when it cannot be made small enough. */
export async function encodeSticker(picture: Blob, limits: Limits): Promise<Blob | null> {
  const bitmap = await decode(picture);
  try {
    // Without a WebP encoder the picture becomes a PNG, which only gets smaller with fewer pixels.
    for (const scale of [1, 0.75, 0.5, 0.375]) {
      const edge = Math.round(limits.max_edge * scale);
      const { width, height } = fitWithin(bitmap.width, bitmap.height, edge, edge);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      // Always as if it were transparent: the other answer can be a JPEG, which the server does not take.
      const blob = await encodeCanvas(canvas, { alpha: true });
      if (blob && blob.size <= limits.max_bytes) return blob;
    }
    return null;
  } finally {
    bitmap.close();
  }
}
