/** Pictures that an Android keyboard inserts: its stickers and GIFs. Elsewhere there is nothing to listen to. */

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { getCapacitorPlatform } from "../utils/constants";

type PictureEvent = { data?: string; mimeType?: string; error?: "unreadable" | "too_large" };
type KeyboardPicturePlugin = {
  accept(options: { on: boolean }): Promise<void>;
  addListener(event: "picture", listener: (event: PictureEvent) => void): Promise<PluginListenerHandle>;
};
const KeyboardPicture = registerPlugin<KeyboardPicturePlugin>("KeyboardPicture");

const isAndroid = () => getCapacitorPlatform() === "android";

/** Says whether the field with the focus takes pictures. The keyboard offers them only then. */
export function acceptKeyboardPictures(on: boolean): void {
  if (!isAndroid()) return;
  KeyboardPicture.accept({ on }).catch((err) => console.error("[keyboardPictures] accept failed:", err));
}

const EXTENSIONS: Record<string, string> = { "image/webp": "webp", "image/png": "png", "image/gif": "gif", "image/jpeg": "jpg" };

/** Null instead of a file: the picture could not be read, or is too large to come this way. */
export function onKeyboardPicture(listener: (file: File | null) => void): () => void {
  if (!isAndroid()) return () => {};
  let isWanted = true;
  let handle: PluginListenerHandle | undefined;
  KeyboardPicture.addListener("picture", ({ data, mimeType = "" }) => {
    if (!isWanted) return;
    if (!data) return listener(null);
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    listener(new File([bytes], `keyboard.${EXTENSIONS[mimeType] ?? "png"}`, { type: mimeType }));
  }).then((added) => {
    handle = added;
    if (!isWanted) void added.remove();
  }, (err) => console.error("[keyboardPictures] listen failed:", err));
  return () => {
    isWanted = false;
    void handle?.remove();
  };
}
