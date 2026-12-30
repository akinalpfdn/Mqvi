/**
 * The phone's own gallery inside the photo screen (shot/ShotGalleryPlugin.kt, ShotGalleryPlugin.swift). The system draws it
 * and it lies over the page: whatever the page has to show in its place needs it out of the way. Lengths are CSS px.
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { ShotBox } from "./shotCamera";

export type GalleryFile = { id: string; path: string; size: number; name: string; mimeType: string };

/** Larger than a message takes, no room for it on the phone, or not to be read. */
export type GalleryFailure = "size" | "storage" | "unreadable";

type ShotGalleryPlugin = {
  /** `shown` is false on phones without such a panel. `canGrow`: large, it scrolls through everything. */
  open(options: { box: ShotBox; maxFiles: number; maxBytes: number; photosOnly: boolean }): Promise<{ shown: boolean; canGrow?: boolean }>;
  place(options: { box: ShotBox; large: boolean }): Promise<void>;
  show(options: { shown: boolean }): Promise<void>;
  /** Takes the user's mark away; says nothing about it. */
  drop(options: { id: string }): Promise<void>;
  close(): Promise<void>;
  /** Marked, its file is on the way. */
  addListener(event: "galleryPicking" | "galleryUnpicked", handler: (event: { id: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: "galleryPicked", handler: (event: GalleryFile) => void): Promise<PluginListenerHandle>;
  addListener(event: "galleryFailed", handler: (event: { id: string; reason: GalleryFailure }) => void): Promise<PluginListenerHandle>;
  /** Pulled up while low; done with marking while large; taken away by the system. */
  addListener(event: "galleryPulled" | "galleryDone" | "galleryGone", handler: () => void): Promise<PluginListenerHandle>;
};

export const ShotGallery = registerPlugin<ShotGalleryPlugin>("ShotGallery");

export const hasShotGallery = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("ShotGallery");
