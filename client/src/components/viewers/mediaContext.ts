import { createContext } from "react";
import type { SharedFile } from "../chat/sharedItems";

export type GalleryEntry = SharedFile & { messageId: string };
export type GalleryControls = {
  entries: GalleryEntry[];
  index: number;
  select: (index: number) => void;
  jump: () => void;
  error: boolean;
  retry: () => void;
};

export const OpenMedia = createContext<((id: string, name: string, mime: string) => void) | null>(null);

/** Scoped to a single mounted gallery, including its portal. */
export const PhotoSources = createContext<Map<string, HTMLImageElement> | null>(null);
