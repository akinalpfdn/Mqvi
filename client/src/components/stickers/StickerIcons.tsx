import type { Sticker, StickerPack } from "../../types";
import StickerPicture from "./StickerPicture";

/** What the tabs show: a clock for the ones used last, a bookmark for everything saved. */
export function RecentIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
}

export function SavedIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10a1 1 0 0 1 1 1v17l-6-4.5L6 21V4a1 1 0 0 1 1-1z" /></svg>;
}

export function PlusIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>;
}

/** A pack is known by its first sticker; an empty one by its first letter. */
export function PackIcon({ pack, cover }: { pack: StickerPack; cover: Sticker | undefined }) {
  return cover ? <StickerPicture sticker={cover} label="" /> : <span lang="" aria-hidden="true">{Array.from(pack.name)[0]}</span>;
}
