import { reportMedia } from "../errorReporting";
import i18n from "../i18n";
import { useToastStore } from "../stores/toastStore";
import type { MediaDetails } from "../utils/mediaEvents";
import type { CameraEffectError } from "./effectSession";

export function effectFailureText(reason: CameraEffectError["reason"]): string {
  return i18n.t(`voice:cameraEffectError_${reason}`);
}

/** For a screen that shows the failure itself. */
export function recordEffectFailure(error: CameraEffectError, scope: MediaDetails["scope"]) {
  // A device below the minimum is an answer, not a fault to look into.
  if (error.reason === "failed") reportMedia("video.effect.failed", { scope });
}

export function reportEffectFailure(error: CameraEffectError, scope: MediaDetails["scope"]) {
  recordEffectFailure(error, scope);
  useToastStore.getState().addToast("error", effectFailureText(error.reason));
}

/** Only a warning: turning the effect off for the user would show the room. */
export function reportSlowEffect(averageMs: number, scope: MediaDetails["scope"]) {
  reportMedia("video.effect.slow", { scope, code: averageMs });
  useToastStore.getState().addToast("warning", i18n.t("voice:cameraEffectSlow"), 10_000);
}
