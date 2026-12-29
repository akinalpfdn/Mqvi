/**
 * Stickers that other apps left in the phone's shared storage. Android only: the user allows one folder in the system's
 * picker and the app reads nothing outside it. An iPhone lets no app look at another's files.
 */

import { Capacitor, registerPlugin } from "@capacitor/core";
import { getCapacitorPlatform } from "../utils/constants";

/** `denied`: no folder is allowed, or not any more. `stopped` and `cancelled`: the user's own doing. */
export type FindFailure = "denied" | "cancelled" | "stopped" | "failed";
export type FoundPicture = { uri: string; size: number };

type StickerFinderPlugin = {
  folder(): Promise<{ allowed: boolean }>;
  choose(): Promise<void>;
  search(): Promise<{ files: FoundPicture[] }>;
  stop(): Promise<void>;
  forget(): Promise<void>;
};
const StickerFinder = registerPlugin<StickerFinderPlugin>("StickerFinder");

export const canFindStickers = () => getCapacitorPlatform() === "android";

function failureOf(err: unknown): FindFailure {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "denied" || code === "cancelled" || code === "stopped") return code;
  console.error("[stickerFinder] failed:", err);
  return "failed";
}

export async function isFolderAllowed(): Promise<boolean> {
  try {
    return (await StickerFinder.folder()).allowed;
  } catch (err) {
    failureOf(err);
    return false;
  }
}

/** Opens the system's folder picker. Null when a folder was chosen. */
export async function chooseFolder(): Promise<FindFailure | null> {
  try {
    await StickerFinder.choose();
    return null;
  } catch (err) {
    return failureOf(err);
  }
}

/** Newest first, each picture once. */
export async function findStickers(): Promise<FoundPicture[] | FindFailure> {
  try {
    return (await StickerFinder.search()).files;
  } catch (err) {
    return failureOf(err);
  }
}

export const stopFinding = () => StickerFinder.stop().catch(failureOf);
export const forgetFolder = () => StickerFinder.forget().catch(failureOf);

/** The address the web view opens a found picture under. */
export const pictureSrc = (uri: string) => Capacitor.convertFileSrc(uri);

export async function readFound(uri: string): Promise<Blob> {
  const response = await fetch(pictureSrc(uri));
  if (!response.ok) throw new Error(`could not read a found picture: ${response.status}`);
  return response.blob();
}
