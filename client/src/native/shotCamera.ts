/**
 * The photo screen's camera in the phone apps (shot/ShotCameraPlugin.kt). Its picture lies under the web view: the page
 * is see-through while the screen is open and draws the controls over it. Lengths are CSS px of the page.
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { MOST_CANVAS_PIXELS } from "../utils/openPicture";

export type ShotBox = { x: number; y: number; width: number; height: number };
export type Flash = "off" | "auto" | "on";
/** `denied`: may be asked again. `blocked`: only the phone's settings help. `busy`: a call has the microphone. */
export type ShotFailure = "denied" | "blocked" | "failed" | "busy" | "storage";
/** Why a recording ended: asked to, too large, no room on the phone, taken away, or nothing of it can be played. */
export type Ending = "asked" | "size" | "storage" | "interrupted" | "failed";
export type NativeShot = { path: string; size: number; width: number; height: number; durationMs?: number; mimeType: string };
export type Lens = { front: boolean; canTurn: boolean; hasFlash: boolean; minZoom: number; maxZoom: number };
/** `blocked`: another app has the camera. `free`: it is back. */
export type ShotState = ({ state: "ready" } & Lens) | { state: "failed" | "blocked" | "free" };

type ShotCameraPlugin = {
  /** The phone remembers the last screen's flash: each one says its own. `shotTilt` comes at once. */
  open(options: { front: boolean; flash: Flash; box: ShotBox }): Promise<void>;
  /** `callCamera` is false when a call did not get its camera back. */
  close(): Promise<{ callCamera: boolean }>;
  place(options: { box: ShotBox }): Promise<void>;
  turn(options: { front: boolean }): Promise<void>;
  take(): Promise<NativeShot>;
  /** Asks for the microphone when it has to: then the finger on the button was interrupted. */
  sound(): Promise<{ state: "granted" | "denied" | "blocked"; asked: boolean }>;
  record(options: { maxBytes: number }): Promise<void>;
  stop(): Promise<void>;
  setFlash(options: { mode: Flash }): Promise<void>;
  setZoom(options: { ratio: number }): Promise<void>;
  focus(options: { x: number; y: number }): Promise<void>;
  discard(options: { path: string }): Promise<void>;
  /** A picture as a JPEG in a file of ours, upright and without what the camera wrote about the place. */
  toJpeg(options: { path: string; maxPixels: number }): Promise<{ path: string; size: number; mimeType: string }>;
  openSettings(): Promise<void>;
  addListener(event: "shotState", handler: (event: ShotState) => void): Promise<PluginListenerHandle>;
  addListener(event: "shotRecorded", handler: (event: { shot?: NativeShot; ending: Ending }) => void): Promise<PluginListenerHandle>;
  addListener(event: "shotTime", handler: (event: { ms: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: "shotTilt", handler: (event: { degrees: number }) => void): Promise<PluginListenerHandle>;
};

export const ShotCamera = registerPlugin<ShotCameraPlugin>("ShotCamera");

/** Older apps, the web and the desktop have none. */
export const hasShotCamera = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("ShotCamera");

export function shotFailure(err: unknown): ShotFailure {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "denied" || code === "blocked" || code === "busy" || code === "storage" ? code : "failed";
}

export function nameOfShot(mimeType: string, at: Date): string {
  const digits = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}${digits(at.getMonth() + 1)}${digits(at.getDate())}`;
  const time = `${digits(at.getHours())}${digits(at.getMinutes())}${digits(at.getSeconds())}`;
  return mimeType === "video/mp4" ? `video-${day}-${time}.mp4` : `photo-${day}-${time}.jpg`;
}

/** Where an element is on the page, for a native view that takes its place. */
export function boxOf(el: HTMLElement): ShotBox {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { x: left, y: top, width, height };
}

type ShotFile = Pick<NativeShot, "path" | "size" | "mimeType"> & { name?: string };

/** Reads a shot into the page. Its file stays on the phone. */
export async function fileOfShot(shot: ShotFile): Promise<File> {
  const response = await fetch(Capacitor.convertFileSrc(shot.path));
  // Status 0: iOS serves files without one (see nativePicker.ts).
  if (response.status !== 0 && !response.ok) throw new Error(`could not read a shot: ${response.status}`);
  const blob = await response.blob();
  // 0: a gallery did not say how large its file is.
  if (!blob.size || (shot.size > 0 && blob.size !== shot.size)) throw new Error("a shot came back cut");
  return new File([blob], shot.name ?? nameOfShot(shot.mimeType, new Date()), { type: shot.mimeType });
}

/**
 * Takes a file off the phone: a shot, or the copy that iOS's file picker makes and forgets. The plugin leaves anything else
 * alone, such as what Android's picker names, which is the gallery's own.
 */
export const discardFile = (path: string) => void ShotCamera.discard({ path }).catch(() => {});

/** Brings a shot into the page and takes its file off the phone, whether that worked or not. */
export async function readShot(shot: ShotFile): Promise<File> {
  try {
    return await fileOfShot(shot);
  } finally {
    discardFile(shot.path);
  }
}

/** Android's web view opens none of these, and Safari only from iOS 17 on. */
const PHONE_FORMAT = /^image\/hei[cf]/i;

/**
 * Brings a picture that is worked on into the page, as a JPEG when it is in a phone's own format, and takes its file off the
 * phone. Null when it is in no such format, or the phone could not change it.
 */
export async function readPhoneFormat({ path, name, mimeType }: { path: string; name: string; mimeType: string }): Promise<File | null> {
  if (!PHONE_FORMAT.test(mimeType)) return null;
  try {
    const made = await ShotCamera.toJpeg({ path, maxPixels: MOST_CANVAS_PIXELS });
    const file = await readShot({ ...made, name: `${name.replace(/\.[^.]*$/, "")}.jpg` });
    discardFile(path);
    return file;
  } catch (err) {
    console.error("[shotCamera] a picture could not be made a JPEG, it stays as it is:", err);
    return null;
  }
}
