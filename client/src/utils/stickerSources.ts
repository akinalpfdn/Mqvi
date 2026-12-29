/**
 * Pictures that were scaled down on their way to becoming a sticker have other bytes afterwards. This device remembers
 * which file became which sticker, by their SHA-256, to know the file again. Whether the sticker is still kept is the
 * library's to say.
 */

const KEY = "mqvi_sticker_sources";
/** As many as an account keeps. */
const MAX = 2000;

export function readStickerSources(): Map<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(stored)) return new Map();
    return new Map(stored.filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2 && pair.every((hash) => typeof hash === "string")));
  } catch {
    return new Map();
  }
}

export function rememberStickerSource(source: string, sticker: string): void {
  if (source === sticker) return;
  const known = readStickerSources();
  // To the end: the oldest go first.
  known.delete(source);
  known.set(source, sticker);
  try {
    localStorage.setItem(KEY, JSON.stringify([...known].slice(-MAX)));
  } catch {
    // Storage is full or off: the file is offered again, and adding it once more changes nothing.
  }
}
