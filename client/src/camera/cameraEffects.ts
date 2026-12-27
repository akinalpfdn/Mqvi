import greenhouse from "./backgrounds/greenhouse.webp";
import greenhousePortrait from "./backgrounds/portrait/greenhouse.webp";
import library from "./backgrounds/library.webp";
import libraryPortrait from "./backgrounds/portrait/library.webp";
import livingRoom from "./backgrounds/living-room.webp";
import livingRoomPortrait from "./backgrounds/portrait/living-room.webp";
import mountains from "./backgrounds/mountains.webp";
import mountainsPortrait from "./backgrounds/portrait/mountains.webp";
import nightCity from "./backgrounds/night-city.webp";
import nightCityPortrait from "./backgrounds/portrait/night-city.webp";
import office from "./backgrounds/office.webp";
import officePortrait from "./backgrounds/portrait/office.webp";
import seaside from "./backgrounds/seaside.webp";
import seasidePortrait from "./backgrounds/portrait/seaside.webp";
import studio from "./backgrounds/studio.webp";
import studioPortrait from "./backgrounds/portrait/studio.webp";

/**
 * `portrait` is the same room for a phone held upright, where only the empty middle of `image` would
 * be left.
 * Generated for mqvi, no third-party photo among them. The ids are stored on users' devices: never
 * rename one.
 */
export const CAMERA_BACKGROUNDS = [
  { id: "office", image: office, portrait: officePortrait },
  { id: "living-room", image: livingRoom, portrait: livingRoomPortrait },
  { id: "library", image: library, portrait: libraryPortrait },
  { id: "night-city", image: nightCity, portrait: nightCityPortrait },
  { id: "mountains", image: mountains, portrait: mountainsPortrait },
  { id: "seaside", image: seaside, portrait: seasidePortrait },
  { id: "greenhouse", image: greenhouse, portrait: greenhousePortrait },
  { id: "studio", image: studio, portrait: studioPortrait },
] as const;

export type CameraBackgroundId = (typeof CAMERA_BACKGROUNDS)[number]["id"];
/** What stands behind the person on camera. */
export type CameraEffect = "none" | "blur" | CameraBackgroundId;
export type ActiveCameraEffect = Exclude<CameraEffect, "none">;

export const CAMERA_EFFECTS: readonly CameraEffect[] = ["none", "blur", ...CAMERA_BACKGROUNDS.map(({ id }) => id)];

export function isCameraEffect(value: unknown): value is CameraEffect {
  return (CAMERA_EFFECTS as readonly unknown[]).includes(value);
}
