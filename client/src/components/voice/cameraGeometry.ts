import type { CSSProperties } from "react";

/** The camera occupies the entire rounded box, even when the height limit wins. */
export function cameraGeometry(ratio?: number): CSSProperties & { "--camera-ratio": number } {
  return { "--camera-ratio": ratio && ratio > 0 && Number.isFinite(ratio) ? ratio : 16 / 9 };
}
