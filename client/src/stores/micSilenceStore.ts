/**
 * Whether the call's mic has stayed silent after being reopened (hooks/useSilentCaptureRestart), and
 * the way to reopen it by hand. Read by the user bar; empty outside a call.
 */
import { create } from "zustand";

type MicSilenceStore = {
  isSilent: boolean;
  /** Reopens the call's mic; null when no call mic is watched. */
  reconnect: (() => void) | null;
  setSilent: (isSilent: boolean) => void;
  setReconnect: (reconnect: (() => void) | null) => void;
};

export const useMicSilenceStore = create<MicSilenceStore>((set) => ({
  isSilent: false,
  reconnect: null,
  setSilent: (isSilent) => set({ isSilent }),
  setReconnect: (reconnect) => set({ reconnect }),
}));
