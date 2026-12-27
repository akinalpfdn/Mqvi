import { getCapacitorPlatform, isCapacitor } from "../utils/constants";

/** Android captures the camera itself and has no effects yet; iOS does both natively (CameraEffect.swift). */
export function offersCameraEffects(): boolean {
  return !isCapacitor() || getCapacitorPlatform() === "ios";
}

/** Why this device cannot separate the background: the browser lacks an API, or there is no usable graphics card. */
export type EffectBlocker = "browser" | "gpu";

/** The minimum an effect needs, checked before any capture. Null when the device meets it. */
export function cameraEffectBlocker(): EffectBlocker | null {
  // The app does the work itself; the web view's abilities say nothing about it.
  if (isCapacitor()) return null;
  if (typeof OffscreenCanvas === "undefined" || typeof VideoFrame === "undefined" ||
      typeof createImageBitmap === "undefined" || typeof WebGL2RenderingContext === "undefined") return "browser";
  const canStream = "MediaStreamTrackProcessor" in window && "MediaStreamTrackGenerator" in window;
  if (!canStream && !("captureStream" in HTMLCanvasElement.prototype)) return "browser";
  try {
    // The caveat flag refuses software rendering, which would run every frame on the processor.
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (!gl) return "gpu";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  } catch {
    return "gpu";
  }
}
