// Native attachment picking on mobile. Web and Electron keep their `<input type="file">`: only a
// natively picked file has a path native code can open for frame extraction.

import { Capacitor } from "@capacitor/core";
import { FilePicker } from "@capawesome/capacitor-file-picker";
import { discardFile, readPhoneFormat } from "../native/shotCamera";
import { hasVideoEdit, type Media } from "../native/videoEdit";
import { isCapacitor, MAX_FILE_SIZE } from "./constants";
import { kindOf } from "./fileKind";
import { pickLimit, type FileLimit, type TooLarge } from "./fileLimits";

/** What is asked for. "camera" is no picker's work: the app has its own (shotCameraStore), a browser its input. */
export type PickKind = "images" | "media" | "files" | "camera";

export function supportsNativePicker(kind: PickKind = "media"): boolean {
  if (!isCapacitor() || kind === "camera") return false;
  const platform = Capacitor.getPlatform();
  return platform === "android" || platform === "ios";
}

// Native path for a picked File. A WeakMap avoids threading it through every File[] holder.
const nativePaths = new WeakMap<File, string>();

export function nativePathOf(file: File): string | undefined {
  return nativePaths.get(file);
}

/** Nothing needs the phone's own file behind it any more. */
export function releaseNativeFile(file: File) {
  const path = nativePaths.get(file);
  if (path === undefined) return;
  nativePaths.delete(file);
  discardFile(path);
}

// Turns a native path into a File. MEMORY: this materialises a Blob where a web File streams from
// disk. Assumed equivalent (Chromium backs large blobs with disk) but unmeasured — see PHASE-117.
async function fileFromNativePath(path: string, name: string, mimeType: string): Promise<File> {
  const response = await fetch(Capacitor.convertFileSrc(path));
  // Status 0 is not a failure. Only Android's converted URL points at a real local HTTP server;
  // iOS serves the file through a WKWebView custom scheme handler, and those responses carry no
  // status even when the entire body arrives. Treating 0 as not-ok refused every iOS pick while
  // holding the complete file, and the user saw only "could not read this file".
  if (response.status !== 0 && !response.ok) {
    throw new Error(`Failed to read picked file: HTTP ${response.status}`);
  }
  const blob = await response.blob();
  // With no status to trust on iOS, the body is the only evidence the read worked.
  if (blob.size === 0) {
    throw new Error("Picked file read back empty");
  }
  // blob.type is empty over the custom scheme, so the picker's own mime type leads.
  const type = mimeType || kindOf(new Uint8Array(await blob.slice(0, 16).arrayBuffer())) || blob.type;
  return new File([blob], name, { type });
}

/**
 * Backing out of the picker is a normal thing to do, and both plugins report it by throwing. The
 * only signal they give is the message text, which differs per plugin and per platform, so this is
 * matched loosely on purpose. Keeping it here means callers never have to know plugin error strings.
 */
function isCancellation(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /cancel/i.test(message);
}

/** What the picker came back with: what it could read, what it could not, and what was too big. */
export type PickResult = {
  /** In the picker's order. Videos are left on the phone when that was asked for. */
  media: Media[];
  skipped: string[];
  oversized: TooLarge[];
  /** Picked beyond the room there was. */
  surplus: { name: string }[];
};

/**
 * Opens the platform picker. Cancelling is not an error and comes back as an empty result.
 *
 * `limit` is checked against the size the picker reports, before the file is read. Reading first
 * pulled the whole thing into the WebView — an 800MB video was fully materialised only to be
 * rejected by a 25MB cap, which is an OOM on a phone rather than a toast.
 *
 * `isWorkedOn`: what comes is written anew, so large photos may come too and videos stay on the phone.
 *
 * `maxFiles` is how much room there is left, handed to the OS picker so it stops the selection
 * itself. Only iOS's gallery can: the plugin's other pickers know one file or any number, so what is
 * picked beyond the room comes back as `surplus`, unread.
 */
export async function pickNative(kind: PickKind, maxFiles: number, limit: FileLimit, isWorkedOn = false): Promise<PickResult> {
  if (maxFiles <= 0) return { media: [], skipped: [], oversized: [], surplus: [] };
  try {
    return await runPicker(kind, maxFiles, limit, isWorkedOn);
  } catch (err) {
    if (isCancellation(err)) return { media: [], skipped: [], oversized: [], surplus: [] };
    throw err;
  }
}

async function runPicker(kind: PickKind, maxFiles: number, limit: FileLimit, isWorkedOn: boolean): Promise<PickResult> {
  const stopsItself = kind !== "files" && Capacitor.getPlatform() === "ios";
  const options = { readData: false, limit: stopsItself || maxFiles === 1 ? maxFiles : 0 };
  const result = kind === "images" ? await FilePicker.pickImages(options)
    : kind === "media" ? await FilePicker.pickMedia(options) : await FilePicker.pickFiles(options);

  // readData is off on purpose — base64ing a 100 MB video to move it across the bridge would cost
  // far more than it buys, so each file is read from its path instead.
  const media: Media[] = [];
  const skipped: string[] = [];
  const oversized: TooLarge[] = [];
  const keepsVideos = isWorkedOn && hasVideoEdit();

  const surplus = result.files.slice(maxFiles);
  for (const { path } of surplus) if (path) discardFile(path);

  for (const entry of result.files.slice(0, maxFiles)) {
    if (!entry.path) {
      skipped.push(entry.name);
      continue;
    }
    const { path, name } = entry;
    // Whoever has the file need not say what it is, nor how large. Then the file itself does, once it is read.
    const isNamed = !!entry.mimeType;
    const refuse = (own: FileLimit) => {
      oversized.push({ name, limit: own });
      discardFile(path);
    };
    try {
      if (!isNamed && entry.size > MAX_FILE_SIZE) { refuse({ maxBytes: MAX_FILE_SIZE }); continue; }
      const read = isNamed ? null : await fileFromNativePath(path, name, "");
      const mimeType = read?.type ?? entry.mimeType;
      const size = read?.size ?? Math.max(0, entry.size);
      const isVideo = mimeType.startsWith("video/");
      if (keepsVideos && isVideo) {
        media.push({ path, name, size, mimeType, from: "gallery" });
        continue;
      }
      const own = pickLimit(mimeType, limit, isWorkedOn);
      if (size > own.maxBytes) { refuse(own); continue; }
      const jpeg = isWorkedOn ? await readPhoneFormat({ path, name, mimeType }) : null;
      const file = jpeg ?? read ?? await fileFromNativePath(path, name, mimeType);
      if (file.size > own.maxBytes) { refuse(own); continue; }
      media.push(file);
      if (jpeg) continue;
      // Only a video's picture may have to come from the phone, at the send (attachmentPreview.ts).
      if (isVideo) nativePaths.set(file, path);
      else discardFile(path);
    } catch (err) {
      // One unreadable file used to reject the whole call, throwing away everything already read.
      // error, not warn: the production build strips warn (vite.config.ts marks it pure), and this
      // is the only account of a failure the user is being shown a toast about.
      console.error(`[nativePicker] skipped ${entry.name}:`, err);
      skipped.push(entry.name);
      discardFile(entry.path);
    }
  }
  return { media, skipped, oversized, surplus: surplus.map(({ name }) => ({ name })) };
}
