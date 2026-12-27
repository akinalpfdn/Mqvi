import greenhouse from "./backgrounds/greenhouse.webp";
import library from "./backgrounds/library.webp";
import livingRoom from "./backgrounds/living-room.webp";
import mountains from "./backgrounds/mountains.webp";
import nightCity from "./backgrounds/night-city.webp";
import office from "./backgrounds/office.webp";
import seaside from "./backgrounds/seaside.webp";
import studio from "./backgrounds/studio.webp";

/** Generated for mqvi, no third-party photo among them. The ids are stored on users' devices: never rename one. */
export const CAMERA_BACKGROUNDS = [
  { id: "office", image: office },
  { id: "living-room", image: livingRoom },
  { id: "library", image: library },
  { id: "night-city", image: nightCity },
  { id: "mountains", image: mountains },
  { id: "seaside", image: seaside },
  { id: "greenhouse", image: greenhouse },
  { id: "studio", image: studio },
] as const;

export type CameraBackgroundId = (typeof CAMERA_BACKGROUNDS)[number]["id"];
/** What stands behind the person on camera. */
export type CameraEffect = "none" | "blur" | CameraBackgroundId;
export type ActiveCameraEffect = Exclude<CameraEffect, "none">;

export const CAMERA_EFFECTS: readonly CameraEffect[] = ["none", "blur", ...CAMERA_BACKGROUNDS.map(({ id }) => id)];

export function isCameraEffect(value: unknown): value is CameraEffect {
  return (CAMERA_EFFECTS as readonly unknown[]).includes(value);
}
