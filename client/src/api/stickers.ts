/** Sticker API — the stickers the signed-in user saved, and the packs that group them. Sending one is part of the message endpoints. */

import { apiClient } from "./client";
import type { Sticker, StickerChange, StickerNews } from "../types";

/** One picture is small: an upload with no answer by now is lost. */
const UPLOAD_TIMEOUT_MS = 60_000;

const packPath = (packId: string) => `/stickers/packs/${encodeURIComponent(packId)}`;

/** The message a sticker is saved from. */
export type StickerSource = { kind: "channel" | "dm" | "group"; message_id: string };

/** Everything, or only what changed after a revision. */
export function getStickers(since?: number) {
  return apiClient<StickerNews>(since ? `/stickers?since=${since}` : "/stickers");
}

export function createStickerPack(name: string) {
  return apiClient<StickerChange>("/stickers/packs", { method: "POST", body: { name } });
}

export function renameStickerPack(packId: string, name: string) {
  return apiClient<StickerChange>(packPath(packId), { method: "PATCH", body: { name } });
}

export function deleteStickerPack(packId: string) {
  return apiClient<StickerChange>(packPath(packId), { method: "DELETE" });
}

export function orderStickerPacks(ids: string[]) {
  return apiClient<StickerChange>("/stickers/order", { method: "PUT", body: { ids } });
}

export function orderStickers(packId: string, ids: string[]) {
  return apiClient<StickerChange>(`${packPath(packId)}/order`, { method: "PUT", body: { ids } });
}

/** Puts saved stickers into a pack. */
export function addToStickerPack(packId: string, ids: string[]) {
  return apiClient<StickerChange>(`${packPath(packId)}/stickers`, { method: "POST", body: { ids } });
}

/** Out of the pack; they stay saved. */
export function takeFromStickerPack(packId: string, ids: string[]) {
  return apiClient<StickerChange>(`${packPath(packId)}/stickers/remove`, { method: "POST", body: { ids } });
}

/** Out of what the user saved, and out of every pack. */
export function removeStickers(ids: string[]) {
  return apiClient<StickerChange>("/stickers/remove", { method: "POST", body: { ids } });
}

function sendPicture<T>(path: string, picture: Blob, packId?: string | null) {
  const body = new FormData();
  if (packId) body.append("pack_id", packId);
  // The server names and types the file from its bytes.
  body.append("file", picture, "sticker");
  return apiClient<T>(path, { method: "POST", body, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
}

/** Saves a picture, and puts it into a pack if one is named. */
export function uploadSticker(picture: Blob, packId: string | null) {
  return sendPicture<StickerChange>("/stickers", picture, packId);
}

/** For a sticker that goes into a message and is not saved. It can be sent for some days. */
export function uploadOutgoingSticker(picture: Blob) {
  return sendPicture<Sticker>("/stickers/outgoing", picture);
}

export function saveSticker(source: StickerSource) {
  return apiClient<StickerChange>("/stickers/saved", { method: "POST", body: source });
}
