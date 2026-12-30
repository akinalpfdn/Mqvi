/** The file an edited photo goes out as. */

import { encodeCanvas } from "./imageEncoding";
import { isUntouched, type Edit, type Size } from "./photoEdit";
import { paintFinished } from "./photoPaint";

/** iOS gives a canvas no more pixels than this. */
const MOST_PIXELS = 16_000_000;
const QUALITIES = [0.93, 0.86, 0.75];
const SMALLER = 0.75;
/** What every phone and computer shows. A phone's own format, HEIC, becomes one of these. */
const EVERYWHERE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const uint16 = (bytes: Uint8Array, at: number) => (bytes[at] << 8) | bytes[at + 1];

/** The Exif orientation in a JPEG's APP1, 1 when there is none. */
function orientationIn(app1: Uint8Array): number {
  const view = new DataView(app1.buffer, app1.byteOffset, app1.byteLength);
  if (app1.length < 18 || String.fromCharCode(...app1.subarray(4, 8)) !== "Exif") return 1;
  const tiff = 10;
  const little = view.getUint16(tiff) === 0x4949;
  const first = tiff + view.getUint32(tiff + 4, little);
  if (first + 2 > app1.length) return 1;
  const entries = view.getUint16(first, little);
  for (let i = 0; i < entries; i++) {
    const entry = first + 2 + i * 12;
    if (entry + 12 > app1.length) return 1;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) || 1;
  }
  return 1;
}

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

/**
 * A JPEG without what the camera wrote about itself, the place and the time. The picture is not encoded again, so it loses
 * nothing. Null when it is not a JPEG that can be read.
 */
export function withoutMetadata(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  if (bytes.length < 4 || uint16(bytes, 0) !== 0xffd8) return null;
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
    if (marker === 0xe1) orientation = Math.max(orientation, orientationIn(segment));
    // APP0 is the format, APP2 the colours, APP14 how they are stored. The other notes and the comments go.
    const isNote = (marker >= 0xe0 && marker <= 0xef && ![0xe0, 0xe2, 0xee].includes(marker)) || marker === 0xfe;
    // The second picture of a phone's HDR photo hangs on an APP2 of its own, and has metadata too.
    const isIndex = marker === 0xe2 && String.fromCharCode(...segment.subarray(4, 7)) === "MPF";
    if (!isNote && !isIndex) kept.push(segment);
    at = end;
  }
  return null;
}

/** What is drawn on for the file: the picture at its full size, upright. */
export async function openPhoto(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: "from-image" });
}

const renamed = (name: string, type: string) => `${name.replace(/\.[^.]*$/, "")}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;

/** Null when it cannot be made. Untouched photos go out as they were, without what the camera wrote into them. */
export async function finishPhoto(file: File, size: Size, edit: Edit, maxBytes: number): Promise<File | null> {
  const touched = !isUntouched(edit, size);
  if (!touched && file.size <= maxBytes && EVERYWHERE.has(file.type)) {
    if (file.type !== "image/jpeg") return file;
    const clean = withoutMetadata(new Uint8Array(await file.arrayBuffer()));
    if (clean) return new File([clean], file.name, { type: file.type });
  }
  const source = await openPhoto(file);
  try {
    const { crop } = edit.look;
    // A PNG can have holes, which a JPEG would fill with black.
    const alpha = file.type === "image/png" || file.type === "image/webp";
    let scale = Math.min(1, Math.sqrt(MOST_PIXELS / (crop.width * crop.height)));
    for (let round = 0; round < 6; round++, scale *= SMALLER) {
      const canvas = paintFinished(source, size, edit, scale);
      for (const quality of QUALITIES) {
        const blob = await encodeCanvas(canvas, { alpha, quality });
        if (!blob) return null;
        if (blob.size <= maxBytes) return new File([blob], renamed(file.name, blob.type), { type: blob.type });
        // Nothing to gain: a PNG knows no quality.
        if (blob.type === "image/png") break;
      }
    }
    return null;
  } finally {
    source.close();
  }
}
