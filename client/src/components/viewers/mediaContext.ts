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
