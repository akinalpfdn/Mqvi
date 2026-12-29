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

export function BackIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>;
}

export function MoreIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>;
}

export function CloseIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>;
}

export function GroupIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="3" /><path d="M4 15.5A2 2 0 0 1 3 14V6a3 3 0 0 1 3-3h8a2 2 0 0 1 1.5 1M14.5 11.5v6m-3-3h6" /></svg>;
}

export function DeleteIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg>;
}

export function FindIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14" /></svg>;
}

export function PictureIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="9" cy="10" r="1.5" /><path d="m4 18 5-4 3 2 4-4 4 4" /></svg>;
}
