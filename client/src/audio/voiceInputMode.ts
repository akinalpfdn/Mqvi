import type { InputMode } from "../stores/slices/voiceSettingsSlice";
import { isCapacitor, isElectron } from "../utils/constants";

// The preference syncs with desktop. A phone must not wait for a key it cannot press,
// or overwrite the saved desktop mode when another voice setting changes.
export function supportsVoiceHotkeys(): boolean {
  return isElectron() || (!isCapacitor() && !window.matchMedia?.("(pointer: coarse)").matches);
}

export function effectiveInputMode({ inputMode }: { inputMode: InputMode }): InputMode {
  return inputMode === "push_to_talk" && supportsVoiceHotkeys() ? inputMode : "voice_activity";
}
