/** The file an edited photo goes out as. */

import { encodeCanvas } from "./imageEncoding";
import { MOST_CANVAS_PIXELS, openPicture } from "./openPicture";
import { isUntouched, type Edit, type Size } from "./photoEdit";
import { paintFinished } from "./photoPaint";

const QUALITIES = [0.93, 0.86, 0.75];
const SMALLER = 0.75;
/** What every phone and computer shows. A phone's own format, HEIC, becomes one of these. */
const EVERYWHERE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const uint16 = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];

/** Which way up the picture is, as Exif has it. 1 when it does not say. */
function orientationIn(tiff: Uint8Array): number {
  if (tiff.length < 8) return 1;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = view.getUint16(0) === 0x4949;
  const first = view.getUint32(4, little);
  if (first + 2 > tiff.length) return 1;
  const entries = view.getUint16(first, little);
  for (let i = 0; i < entries; i++) {
    const entry = first + 2 + i * 12;
    if (entry + 12 > tiff.length) return 1;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) || 1;
  }
  return 1;
}

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/**
 * Where the picture that begins with the scan at `at` ends. A phone can hang a second one behind it, with a place and a
 * time of its own.
 */
function endOfPicture(bytes: Uint8Array, at: number): number {
  while (at + 4 <= bytes.length) {
    // From a marker with a length to the next marker that is no part of the picture's data.
    at += 2 + uint16(bytes, at + 2);
    while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && bytes[at + 1] !== 0xff && (bytes[at + 1] & 0xf8) !== 0xd0)) at++;
    if (bytes[at + 1] === 0xd9) return at + 2;
  }
  return bytes.length;
}

/** Only which way up the picture is. */
const exifWith = (orientation: number) => new Uint8Array([
  0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1,
  0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0,
]);

function cleanJpeg(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  const kept: Uint8Array<ArrayBuffer>[] = [];
  let orientation = 1;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xda) {
      kept.push(bytes.subarray(at, endOfPicture(bytes, at)));
      const turned = orientation > 1 && orientation <= 8 ? [exifWith(orientation)] : [];
      return new Blob([bytes.subarray(0, 2), ...turned, ...kept], { type: "image/jpeg" });
    }
    const end = at + 2 + uint16(bytes, at + 2);
    if (end <= at + 3 || end > bytes.length) return null;
    const segment = bytes.subarray(at, end);
    if (marker === 0xe1 && ascii(segment, 4, 4) === "Exif") orientation = Math.max(orientation, orientationIn(segment.subarray(10)));
    // APP0 is the format, APP2 the colours, APP14 how they are stored. The other notes and the comments go.
    const isNote = (marker >= 0xe0 && marker <= 0xef && ![0xe0, 0xe2, 0xee].includes(marker)) || marker === 0xfe;
    // The second picture of a phone's HDR photo hangs on an APP2 of its own, and has metadata too.
    const isIndex = marker === 0xe2 && ascii(segment, 4, 3) === "MPF";
    if (!isNote && !isIndex) kept.push(segment);
    at = end;
  }
  return null;
}

const PNG_NOTES = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME"];

function cleanPng(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept = [bytes.subarray(0, 8)];
  let orientation = 1, isMoving = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const name = ascii(bytes, at + 4, 4), end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return null;
    if (name === "acTL") isMoving = true;
    if (name === "eXIf") orientation = orientationIn(bytes.subarray(at + 8, end - 4));
    if (!PNG_NOTES.includes(name)) kept.push(bytes.subarray(at, end));
    // Whatever hangs behind the end is no part of the picture.
    if (name === "IEND") return orientation > 1 && !isMoving ? null : new Blob(kept, { type: "image/png" });
    at = end;
  }
  return null;
}

function cleanWebp(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const whole = 8 + view.getUint32(4, true);
  if (whole > bytes.length) return null;
  const kept: Uint8Array<ArrayBuffer>[] = [];
  let orientation = 1, isMoving = false;
  for (let at = 12; at + 8 <= whole;) {
    const name = ascii(bytes, at, 4), length = view.getUint32(at + 4, true), end = at + 8 + length + (length % 2);
    if (end > whole) return null;
    let chunk = bytes.subarray(at, end);
    if (name === "EXIF") {
      const body = bytes.subarray(at + 8, at + 8 + length);
      orientation = orientationIn(ascii(body, 0, 4) === "Exif" ? body.subarray(6) : body);
    }
    if (name === "VP8X") {
      isMoving = (chunk[8] & 0x02) !== 0;
      chunk = chunk.slice();
      // The marks for Exif and XMP.
      chunk[8] &= ~0x0c;
    }
    if (name !== "EXIF" && name !== "XMP ") kept.push(chunk);
    at = end;
  }
  if (!kept.length || (orientation > 1 && !isMoving)) return null;
  const head = bytes.slice(0, 12);
  new DataView(head.buffer).setUint32(4, 4 + kept.reduce((sum, chunk) => sum + chunk.length, 0), true);
  return new Blob([head, ...kept], { type: "image/webp" });
}

/**
 * A picture without what the camera wrote about itself, the place and the time. It is not encoded again, so it loses nothing.
 * Null when it cannot be read, or when only those notes say which way up it is: then it has to be drawn anew.
 */
export function withoutMetadata(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  if (bytes.length < 12) return null;
  if (uint16(bytes, 0) === 0xffd8) return cleanJpeg(bytes);
  if (ascii(bytes, 1, 3) === "PNG") return cleanPng(bytes);
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return cleanWebp(bytes);
  return null;
}

/** For a file that the page cannot open: what can be taken out of it is, the rest goes as it is. */
export async function withoutPlace(file: File): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  const clean = withoutMetadata(new Uint8Array(await file.arrayBuffer()));
  return clean ? new File([clean], file.name, { type: file.type }) : file;
}

/** What is drawn on for the file: the picture at its full size, upright. */
export const openPhoto = openPicture;

const renamed = (name: string, type: string) => `${name.replace(/\.[^.]*$/, "")}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;

/** Null when it cannot be made. Untouched photos go out as they were, without what the camera wrote into them. */
export async function finishPhoto(file: File, size: Size, edit: Edit, maxBytes: number): Promise<File | null> {
  const touched = !isUntouched(edit, size);
  if (!touched && file.size <= maxBytes && EVERYWHERE.has(file.type)) {
    // It has no such notes, and written anew it would stand still.
    if (file.type === "image/gif") return file;
    const clean = withoutMetadata(new Uint8Array(await file.arrayBuffer()));
    if (clean) return new File([clean], file.name, { type: file.type });
  }
  const source = await openPhoto(file);
  try {
    const { crop } = edit.look;
    // A PNG can have holes, which a JPEG would fill with black.
    const alpha = file.type === "image/png" || file.type === "image/webp";
    let scale = Math.min(1, Math.sqrt(MOST_CANVAS_PIXELS / (crop.width * crop.height)));
    for (let round = 0; round < 6; round++, scale *= SMALLER) {
      const canvas = paintFinished(source, size, edit, scale);
      try {
        for (const quality of QUALITIES) {
          const blob = await encodeCanvas(canvas, { alpha, quality });
          if (!blob) return null;
          if (blob.size <= maxBytes) return new File([blob], renamed(file.name, blob.type), { type: blob.type });
          // Nothing to gain: a PNG knows no quality.
          if (blob.type === "image/png") break;
        }
      } finally {
        // Its pixels go now, not whenever the page cleans up: the next photo needs as many.
        canvas.width = canvas.height = 0;
      }
    }
    return null;
  } finally {
    source.close();
  }
}
