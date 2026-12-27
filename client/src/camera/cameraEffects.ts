import aurora from "./backgrounds/aurora.webp";
import library from "./backgrounds/library.webp";
import livingRoom from "./backgrounds/living-room.webp";
import mountains from "./backgrounds/mountains.webp";
import nightCity from "./backgrounds/night-city.webp";
import office from "./backgrounds/office.webp";
import seaside from "./backgrounds/seaside.webp";
import softLight from "./backgrounds/soft-light.webp";

/** Own artwork, so there is no licence to carry. The ids are stored on users' devices: never rename one. */
export const CAMERA_BACKGROUNDS = [
  { id: "office", image: office },
  { id: "living-room", image: livingRoom },
  { id: "library", image: library },
  { id: "night-city", image: nightCity },
  { id: "mountains", image: mountains },
  { id: "seaside", image: seaside },
  { id: "aurora", image: aurora },
  { id: "soft-light", image: softLight },
] as const;

export type CameraBackgroundId = (typeof CAMERA_BACKGROUNDS)[number]["id"];
/** What stands behind the person on camera. */
export type CameraEffect = "none" | "blur" | CameraBackgroundId;
export type ActiveCameraEffect = Exclude<CameraEffect, "none">;

export const CAMERA_EFFECTS: readonly CameraEffect[] = ["none", "blur", ...CAMERA_BACKGROUNDS.map(({ id }) => id)];

export function isCameraEffect(value: unknown): value is CameraEffect {
  return (CAMERA_EFFECTS as readonly unknown[]).includes(value);
}
