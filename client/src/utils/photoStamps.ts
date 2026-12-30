/** Pictures that are put on a photo. */

import { resolveAssetUrl } from "./constants";

export type StampPicture = { picture: CanvasImageSource; width: number; height: number; /** An animated one's file. */ moving?: Blob };

const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Letters of this size stay sharp on a large photo. */
const EMOJI_SIZE = 384;

/** An emoji as the phone draws it. */
export function emojiStamp(emoji: string): StampPicture {
  const canvas = document.createElement("canvas");
  const font = `${EMOJI_SIZE}px "Apple Color Emoji", "Noto Color Emoji", "Segoe UI Emoji", sans-serif`;
  const ruler = canvas.getContext("2d");
  if (ruler) ruler.font = font;
  canvas.width = Math.ceil(ruler?.measureText(emoji).width ?? EMOJI_SIZE);
  canvas.height = Math.ceil(EMOJI_SIZE * 1.25);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // A new size forgets the font.
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.fillText(emoji, 0, canvas.height / 2);
  }
  return { picture: canvas, width: canvas.width, height: canvas.height };
}

/** The sticker's picture, its first one when it moves. Its bytes are read by the page: a picture of another address would lock the canvas. */
export async function stickerStamp(sticker: { file_url: string; animated?: boolean }): Promise<StampPicture> {
  const response = await fetch(resolveAssetUrl(sticker.file_url), {
    // What an <img> left in the cache was answered without the permission a page's own read needs.
    cache: "no-store",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`sticker answered ${response.status}`);
  const file = await response.blob();
  const picture = await createImageBitmap(file);
  return { picture, width: picture.width, height: picture.height, moving: sticker.animated ? file : undefined };
}
