import { registerPlugin } from "@capacitor/core";
import { MAX_FILE_SIZE } from "../utils/constants";
import { randomId } from "../utils/randomId";

type SaveResult = { destination: "downloads" | "picked" | "cancelled" };
type AttachmentSaver = {
  append(options: { id: string; offset: number }): Promise<void>;
  save(options: { id: string; name: string; size: number; mime: string }): Promise<SaveResult>;
  discard(options: { id: string }): Promise<void>;
};
const saver = registerPlugin<AttachmentSaver>("AttachmentSaver");
const CHUNK = 256 * 1024;
let active = false;

function readChunk(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = String(reader.result);
      resolve(data.slice(data.indexOf(",") + 1));
    };
    reader.onerror = reader.onabort = () => reject(new Error("Could not read attachment"));
    reader.readAsDataURL(blob);
  });
}

async function append(id: string, offset: number, blob: Blob) {
  const key = "__mqviDownload_" + id + "_" + offset;
  const data = await readChunk(blob);
  Object.defineProperty(window, key, { value: data, configurable: true });
  try {
    await saver.append({ id, offset });
  } finally {
    Reflect.deleteProperty(window, key);
  }
}

// Coalesce small network packets into bounded native writes. A response can
// omit Content-Length or decompress to more bytes than its wire size.
async function stage(id: string, response: Response, progress: () => void, signal: AbortSignal) {
  const length = Number(response.headers.get("Content-Length"));
  if (!response.ok || length > MAX_FILE_SIZE) throw new Error("Attachment unavailable");
  if (!response.body) {
    // Legacy WebViews without readable streams need a known bound.
    if (!(length > 0)) throw new Error("Missing attachment size");
    const blob = await response.blob();
    if (!blob.size || blob.size > MAX_FILE_SIZE) throw new Error("Invalid attachment size");
    if (!response.headers.has("Content-Encoding") && blob.size !== length) throw new Error("Incomplete attachment");
    for (let offset = 0; offset < blob.size; offset += CHUNK) {
      if (signal.aborted) throw new Error("Download cancelled");
      await append(id, offset, blob.slice(offset, offset + CHUNK));
      progress();
    }
    return { size: blob.size, type: blob.type };
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(CHUNK);
  let offset = 0;
  let used = 0;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + used + value.length > MAX_FILE_SIZE) throw new Error("Invalid attachment size");
      for (let start = 0; start < value.length;) {
        const n = Math.min(CHUNK - used, value.length - start);
        buffer.set(value.subarray(start, start + n), used);
        used += n;
        start += n;
        if (used === CHUNK) {
          await append(id, offset, new Blob([buffer]));
          offset += used;
          used = 0;
          if (signal.aborted) throw new Error("Download cancelled");
        }
      }
      if (value.length) progress();
    }
    const size = offset + used;
    if (!size || (length && !response.headers.has("Content-Encoding") && size !== length)) {
      throw new Error("Incomplete attachment");
    }
    if (used && !signal.aborted) await append(id, offset, new Blob([buffer.subarray(0, used)]));
    return { size, type: response.headers.get("Content-Type") ?? "" };
  } finally {
    reader.releaseLock();
  }
}

// The viewer already has access to the signed asset or locally decrypted blob.
// Never pass a signed URL or file bytes in Capacitor's debug-logged call arguments.
export async function downloadAttachment(href: string, filename: string, mime: string, signal?: AbortSignal) {
  if (active) throw new Error("Download already in progress");
  const id = randomId().replaceAll("-", "");
  if (signal?.aborted) return "cancelled";
  active = true;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const progress = () => {
    clearTimeout(timer);
    timer = setTimeout(abort, 60_000);
  };
  progress();
  try {
    const response = await fetch(href, { redirect: "error", signal: controller.signal });
    const { size, type } = await stage(id, response, progress, controller.signal);
    if (controller.signal.aborted) throw new Error("Download cancelled");
    clearTimeout(timer);
    const name = filename.split(/[\\/]/).pop()?.replace(/[<>:"|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "_")
      .replace(/^\.+|[. ]+$/g, "") || "attachment";

    return (await saver.save({ id, name, size, mime: mime || type })).destination;
  } catch (error) {
    abort();
    await saver.discard({ id }).catch(() => undefined);
    if (signal?.aborted) return "cancelled";
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    active = false;
  }
}
