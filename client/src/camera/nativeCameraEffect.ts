import { NativeVoice } from "../utils/nativePlugins";
import { chosenEffect, whileChosen } from "./cameraChoice";
import { CAMERA_BACKGROUNDS, type CameraEffect } from "./cameraEffects";
import { download } from "./effectAssets";
import { CameraEffectError } from "./effectSession";

async function base64(url: string): Promise<string> {
  const blob = await download(url);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** False when the choice changed before the app had it. */
async function send(effect: CameraEffect): Promise<boolean> {
  const background = CAMERA_BACKGROUNDS.find(({ id }) => id === effect);
  if (!background) {
    await NativeVoice.setCameraEffect({ key: effect, kind: effect === "none" ? "none" : "blur" });
    return true;
  }
  // The build puts a hash in the file names, so new artwork gets a new key.
  const key = [effect, background.image, background.portrait].map((part) => part.split("/").pop()).join("|");
  const { needsImages } = await NativeVoice.setCameraEffect({ key, kind: "image" });
  if (!needsImages) return true;
  const images = await whileChosen(effect, Promise.all([base64(background.image), base64(background.portrait)]));
  if (!images) return false;
  const [landscape, portrait] = images.value;
  await NativeVoice.setCameraEffect({ key, kind: "image", landscape, portrait });
  return true;
}

/** Until the app has the choice as it is now. What happened to one given up meanwhile does not matter. */
async function sendChoice() {
  for (;;) {
    const effect = chosenEffect();
    try {
      if (await send(effect) && chosenEffect() === effect) return;
    } catch (error) {
      if (chosenEffect() === effect) throw error;
    }
  }
}

let sending: Promise<void> = Promise.resolve();

/**
 * Hands the choice to the app, which keeps it for calls answered without the page. One at a time, so
 * the last choice is the last one to arrive. Rejects with CameraEffectError when the app refused it.
 */
export function syncNativeCameraEffect(): Promise<void> {
  const sent = sending.then(sendChoice);
  sending = sent.catch(() => {});
  return sent.catch((error: unknown) => { throw new CameraEffectError("failed", error); });
}
