/**
 * The machine's audio devices. Device pickers read this and list nothing themselves. Opening a picker
 * during a call used to open a throwaway mic for the names and list the devices, and the call's audio
 * broke up for half a second on macOS (a Bluetooth headset most of all); which of the two did it was
 * not measured. During a call the list is therefore read again only when the devices change (and by
 * the call itself); outside one, on every open.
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
  /**
   * Lists the devices for a picker: during a call only if they are not listed with their names yet.
   * Outside a call, a picker that offers mics opens one first when the names are hidden (no permission yet).
   */
  ensureListed: (openMicForNames: boolean) => Promise<void>;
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
      if (!navigator.mediaDevices) return;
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

    ensureListed: async (openMicForNames) => {
      // Served over plain http there is no media API at all.
      if (!navigator.mediaDevices) return;
      const { devices } = get();
      const named = devices.length > 0 && devices.every((d) => d.label);
      if (inCall()) {
        if (named) listenForChanges();
        else await get().refresh();
        return;
      }
      // Names stay hidden until the mic was opened once.
      if (!named && openMicForNames) {
        await navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => stream.getTracks().forEach((t) => t.stop()))
          .catch(() => {});
      }
      await get().refresh();
    },
  };
});
