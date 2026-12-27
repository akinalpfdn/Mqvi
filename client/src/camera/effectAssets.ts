import { CAMERA_BACKGROUNDS, type ActiveCameraEffect } from "./cameraEffects";

/** Long enough for the 9 MB runtime on a slow line. The camera is not capturing meanwhile. */
const DOWNLOAD_TIMEOUT_MS = 60_000;
export const MODEL_FILE = "selfie_segmenter.tflite";
const RUNTIME_FILES = ["vision_wasm_internal.js", "vision_wasm_internal.wasm", MODEL_FILE];

/**
 * Where the segmentation runtime and model are served from: our own build, never the package's
 * default CDNs. vite.config.ts writes the files there. Desktop opens index.html from disk.
 */
export function effectAssetBase(): string {
  const { protocol, href, origin } = window.location;
  return new URL(__CAMERA_EFFECT_DIR__, protocol === "file:" ? href : origin).href;
}

export async function download(url: string): Promise<Blob> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  // A server without the file answers with the app's page.
  if (!response.ok || response.headers.get("content-type")?.startsWith("text/html")) {
    throw new Error(`camera effect file unavailable: ${response.status}`);
  }
  return response.blob();
}

let runtime: Promise<typeof import("@livekit/track-processors")> | null = null;
const images = new Map<string, Promise<string>>();

/** Fills the browser cache and loads the package, so that a started camera has nothing left to download. */
export function loadEffectRuntime() {
  runtime ??= Promise.all([
    import("@livekit/track-processors"),
    ...RUNTIME_FILES.map((file) => download(`${effectAssetBase()}/${file}`)),
  ]).then(([library]) => library);
  runtime.catch(() => { runtime = null; });
  return runtime;
}

/** Downloaded and proved to be an image before the camera starts: the package only logs one it cannot read. */
async function loadImage(url: string): Promise<string> {
  const blob = await download(url);
  (await createImageBitmap(blob)).close();
  return URL.createObjectURL(blob);
}

export async function loadEffectImage(effect: ActiveCameraEffect): Promise<string | null> {
  if (effect === "blur") return null;
  const background = CAMERA_BACKGROUNDS.find(({ id }) => id === effect);
  if (!background) throw new Error("unknown camera background");
  let image = images.get(effect);
  if (!image) {
    image = loadImage(background.image);
    images.set(effect, image);
    image.catch(() => images.delete(effect));
  }
  return image;
}
