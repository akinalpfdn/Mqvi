/**
 * The machine's audio devices, listed once and again when they change. Device pickers read this and
 * list nothing themselves: listing devices, and the throwaway mic opened for their names, while a call
 * ran disturbed its audio on macOS for half a second (a Bluetooth headset most of all).
 */
import { create } from "zustand";
import { useVoiceStore } from "./voiceStore";
import { useP2PCallStore } from "./p2pCallStore";
import type { AudioDeviceKind } from "../utils/savedAudioDevice";

export type AudioDevice = { kind: AudioDeviceKind; deviceId: string; label: string };

type AudioDeviceStore = {
  devices: AudioDevice[];
  /** Whether the store follows devicechange already. */
  isListening: boolean;
  /** Lists the devices unless they are listed with their names already. */
  ensureListed: () => Promise<void>;
  /** Lists the devices again: they changed, or a call opened the mic and their names are readable. */
  refresh: () => Promise<void>;
};

function inCall(): boolean {
  return useVoiceStore.getState().currentVoiceChannelId !== null || useP2PCallStore.getState().activeCall !== null;
}

export const useAudioDeviceStore = create<AudioDeviceStore>((set, get) => {
  function listenForChanges(): void {
    if (get().isListening || !navigator.mediaDevices?.addEventListener) return;
    set({ isListening: true });
    navigator.mediaDevices.addEventListener("devicechange", () => {
      void get().refresh();
    });
  }

  return {
    devices: [],
    isListening: false,

    refresh: async () => {
      listenForChanges();
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        set({
          devices: all
            .filter((d): d is MediaDeviceInfo & { kind: AudioDeviceKind } => d.kind === "audioinput" || d.kind === "audiooutput")
            .map((d) => ({ kind: d.kind, deviceId: d.deviceId, label: d.label })),
        });
      } catch (err) {
        console.error("[audioDeviceStore] Failed to list audio devices:", err);
      }
    },

    ensureListed: async () => {
      const { devices } = get();
      if (devices.length > 0 && devices.every((d) => d.label)) {
        listenForChanges();
        return;
      }
      // Names stay hidden until the mic was opened once. Never during a call: that is the disturbance.
      if (!inCall()) {
        await navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => stream.getTracks().forEach((t) => t.stop()))
          .catch(() => {});
      }
      await get().refresh();
    },
  };
});
