import { useCameraEffectStore } from "../stores/cameraEffectStore";
import type { CameraEffect } from "./cameraEffects";

export const chosenEffect = () => useCameraEffectStore.getState().effect;

/**
 * Waits for work an effect needs before it can start. Null as soon as the work no longer matters:
 * another choice, or the end of the camera. A failure does not matter then either.
 */
export function whileChosen<T>(effect: CameraEffect, work: Promise<T>, signal?: AbortSignal): Promise<{ value: T } | null> {
  return new Promise((resolve, reject) => {
    const end = () => {
      unsubscribe();
      signal?.removeEventListener("abort", giveUp);
    };
    const giveUp = () => {
      end();
      resolve(null);
    };
    const unsubscribe = useCameraEffectStore.subscribe((next) => { if (next.effect !== effect) giveUp(); });
    signal?.addEventListener("abort", giveUp, { once: true });
    work.then((value) => resolve({ value }), reject).finally(end);
    if (signal?.aborted || chosenEffect() !== effect) giveUp();
  });
}
