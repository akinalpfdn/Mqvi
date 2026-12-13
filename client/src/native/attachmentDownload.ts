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

// The viewer already has access to the signed asset or locally decrypted blob.
// Never pass a signed URL or file bytes in Capacitor's debug-logged call arguments.
export async function downloadAttachment(href: string, filename: string, mime: string) {
  if (active) throw new Error("Download already in progress");
  const id = randomId().replaceAll("-", "");
  active = true;
  try {
    const response = await fetch(href, { redirect: "error" });
    if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_FILE_SIZE) {
      throw new Error("Attachment unavailable");
    }
    const blob = await response.blob();
    if (!blob.size || blob.size > MAX_FILE_SIZE) throw new Error("Invalid attachment size");
    const name = filename.split(/[\\/]/).pop()?.replace(/[<>:"|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "_")
      .replace(/^\.+|[. ]+$/g, "") || "attachment";

    for (let offset = 0; offset < blob.size; offset += CHUNK) {
      const key = "__mqviDownload_" + id + "_" + offset;
      const data = await readChunk(blob.slice(offset, offset + CHUNK));
      Object.defineProperty(window, key, { value: data, configurable: true });
      try {
        await saver.append({ id, offset });
      } finally {
        Reflect.deleteProperty(window, key);
      }
    }
    return (await saver.save({ id, name, size: blob.size, mime: mime || blob.type })).destination;
  } catch (error) {
    await saver.discard({ id }).catch(() => undefined);
    throw error;
  } finally {
    active = false;
  }
}
