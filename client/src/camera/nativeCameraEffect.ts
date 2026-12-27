import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { NativeVoice } from "../utils/nativePlugins";
import { CAMERA_BACKGROUNDS, type CameraEffect } from "./cameraEffects";
import { download } from "./effectAssets";
import { CameraEffectError } from "./effectSession";
import { offersCameraEffects } from "./effectSupport";

async function base64(url: string): Promise<string> {
  const blob = await download(url);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function send(effect: CameraEffect) {
  const background = CAMERA_BACKGROUNDS.find(({ id }) => id === effect);
  if (!background) {
    await NativeVoice.setCameraEffect({ key: effect, kind: effect === "none" ? "none" : "blur" });
    return;
  }
  // The build puts a hash in the file names, so new artwork gets a new key.
  const key = [effect, background.image, background.portrait].map((part) => part.split("/").pop()).join("|");
  const { needsImages } = await NativeVoice.setCameraEffect({ key, kind: "image" });
  if (!needsImages) return;
  const [landscape, portrait] = await Promise.all([base64(background.image), base64(background.portrait)]);
  await NativeVoice.setCameraEffect({ key, kind: "image", landscape, portrait });
}

let sending: Promise<void> = Promise.resolve();

/**
 * Hands the choice to the app, which keeps it for calls answered without the page. One at a time, so
 * the last choice is the last one to arrive. Rejects with CameraEffectError when the app refused it.
 */
export function syncNativeCameraEffect(): Promise<void> {
  if (!offersCameraEffects()) return Promise.resolve();
  const sent = sending.then(() => send(useCameraEffectStore.getState().effect));
  sending = sent.catch(() => {});
  return sent.catch((error: unknown) => { throw new CameraEffectError("failed", error); });
}
