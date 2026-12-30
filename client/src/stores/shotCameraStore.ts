import { create } from "zustand";
import type { Media } from "../native/videoEdit";

/** `photosOnly`: whoever asks takes no videos. */
export type ShotRequest = { maxFiles: number; maxBytes: number; photosOnly?: boolean };
/** `system`: the user goes on with the phone's own camera app, because this one does not open. */
export type ShotResult = { files: Media[]; system: boolean };

type ShotCameraState = {
  request: ShotRequest | null;
  answer: ((result: ShotResult) => void) | null;
  /** Opens the photo screen. Answers when it closes, with nothing when the user backed out. */
  open: (request: ShotRequest) => Promise<ShotResult>;
  finish: (result: ShotResult) => void;
};

export const useShotCameraStore = create<ShotCameraState>((set, get) => ({
  request: null,
  answer: null,
  open: (request) => new Promise((answer) => {
    get().finish({ files: [], system: false });
    set({ request, answer });
  }),
  finish: (result) => {
    const { answer } = get();
    set({ request: null, answer: null });
    answer?.(result);
  },
}));
