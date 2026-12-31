import { create } from "zustand";
import type { Media } from "../native/videoEdit";
import type { FileLimit } from "../utils/fileLimits";

/** The limit is that of the finished files: photos and videos are worked on. `photosOnly`: whoever asks takes no videos. */
export type ShotRequest = FileLimit & { maxFiles: number; photosOnly?: boolean };
/** `system`: the user goes on with the phone's own camera app, because this one does not open. */
export type ShotResult = { files: Media[]; system: boolean };

type ShotCameraState = {
  request: ShotRequest | null;
  /** Whoever asked is gone: the screen closes with what was taken, as soon as the camera has finished the last of it. */
  isWithdrawn: boolean;
  answer: ((result: ShotResult) => void) | null;
  /** Opens the photo screen. Answers when it closes, with nothing when the user backed out. */
  open: (request: ShotRequest) => Promise<ShotResult>;
  /** Nothing when another one has the screen by now. */
  withdraw: (request: ShotRequest) => void;
  finish: (result: ShotResult) => void;
};

export const useShotCameraStore = create<ShotCameraState>((set, get) => ({
  request: null,
  isWithdrawn: false,
  answer: null,
  open: (request) => new Promise((answer) => {
    get().finish({ files: [], system: false });
    set({ request, answer });
  }),
  withdraw: (request) => {
    if (get().request === request) set({ isWithdrawn: true });
  },
  finish: (result) => {
    const { answer } = get();
    set({ request: null, isWithdrawn: false, answer: null });
    answer?.(result);
  },
}));
