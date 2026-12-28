/** Sticker API — the signed-in user's own packs. Sending one is part of the message endpoints. */

import { apiClient } from "./client";
import type { Sticker, StickerLibrary, StickerPack } from "../types";

/** One picture is small: an upload with no answer by now is lost. */
const UPLOAD_TIMEOUT_MS = 60_000;

const packPath = (packId: string) => `/stickers/packs/${encodeURIComponent(packId)}`;
const itemPath = (packId: string, stickerId: string) => `${packPath(packId)}/stickers/${encodeURIComponent(stickerId)}`;

/** The message a sticker is saved from. */
export type StickerSource = { kind: "channel" | "dm" | "group"; message_id: string };

export function getStickers() {
  return apiClient<StickerLibrary>("/stickers");
}

export function createStickerPack(name: string) {
  return apiClient<StickerPack>("/stickers/packs", { method: "POST", body: { name } });
}

export function renameStickerPack(packId: string, name: string) {
  return apiClient(packPath(packId), { method: "PATCH", body: { name } });
}

export function deleteStickerPack(packId: string) {
  return apiClient(packPath(packId), { method: "DELETE" });
}

export function orderStickerPacks(ids: string[]) {
  return apiClient("/stickers/order", { method: "PUT", body: { ids } });
}

export function orderStickers(packId: string, ids: string[]) {
  return apiClient(`${packPath(packId)}/order`, { method: "PUT", body: { ids } });
}

export function uploadSticker(packId: string, picture: Blob) {
  const body = new FormData();
  // The server names and types the file from its bytes.
  body.append("file", picture, "sticker");
  return apiClient<Sticker>(`${packPath(packId)}/stickers`, {
    method: "POST", body, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
}

export function saveSticker(packId: string, source: StickerSource) {
  return apiClient<Sticker>(`${packPath(packId)}/saved`, { method: "POST", body: source });
}

export function moveSticker(packId: string, stickerId: string, toPackId: string) {
  return apiClient(`${itemPath(packId, stickerId)}/move`, { method: "POST", body: { pack_id: toPackId } });
}

export function removeSticker(packId: string, stickerId: string) {
  return apiClient(itemPath(packId, stickerId), { method: "DELETE" });
}
