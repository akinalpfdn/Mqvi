import { create } from "zustand";
import { isCameraEffect, type CameraEffect } from "../camera/cameraEffects";

/** Stays on this device: another one may not be able to run the effect. */
const STORAGE_KEY = "mqvi_camera_effect";

function loadEffect(): CameraEffect {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return "none";
    // A background this version does not have was still chosen to hide the room.
    return isCameraEffect(saved) ? saved : "blur";
  } catch {
    return "none";
  }
}

type CameraEffectStore = {
  /** The user's choice. A camera that cannot show it stays off, it never falls back to the bare room. */
  effect: CameraEffect;
  isPickerOpen: boolean;
  setEffect: (effect: CameraEffect) => void;
  openPicker: () => void;
  closePicker: () => void;
};

export const useCameraEffectStore = create<CameraEffectStore>((set) => ({
  effect: loadEffect(),
  isPickerOpen: false,
  setEffect: (effect) => {
    set({ effect });
    try {
      localStorage.setItem(STORAGE_KEY, effect);
    } catch {
      /* The choice still holds until the app closes. */
    }
  },
  openPicker: () => set({ isPickerOpen: true }),
  closePicker: () => set({ isPickerOpen: false }),
}));
