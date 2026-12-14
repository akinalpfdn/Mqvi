import light from "../assets/aksam-koyu-acik.svg?raw";
import mobile from "../assets/aksam-koyu-mobile.svg?raw";
import desktop from "../assets/aksam-koyu.svg?raw";
import type { ThemeScheme } from "../styles/themes";
import { isCapacitor } from "./constants";

export type WallpaperEffects = { blur: number; intensity: number | null };
export const DEFAULT_EFFECTS: WallpaperEffects = { blur: 0, intensity: null };

// A null intensity keeps the original wash for each source and color scheme.
export function wallpaperIntensity(effects: WallpaperEffects, custom: boolean, scheme: ThemeScheme) {
  return effects.intensity ?? (custom ? (scheme === "light" ? 22 : 45) : 100);
}

export function builtInWallpaper(scheme: ThemeScheme): Blob {
  const svg = scheme === "light" ? light : isCapacitor() ? mobile : desktop;
  // The responsive artwork has no intrinsic pixel size. Give the image decoder a
  // viewport so it doesn't render the phone artwork at the browser's 300x150 default.
  const size = isCapacitor() ? 'width="360" height="780"' : 'width="960" height="540"';
  return new Blob([svg.replace('width="100%" height="100%"', size)], { type: "image/svg+xml" });
}

// Three separable box passes approximate a Gaussian without relying on canvas.filter
// in WKWebView. Extend the edge pixels so the result has no transparent frame.
export function blurPixels(pixels: Uint8ClampedArray, width: number, height: number, radius: number) {
  const scratch = new Uint8ClampedArray(pixels.length);
  function pass(src: Uint8ClampedArray, dest: Uint8ClampedArray, length: number, lines: number, stride: number, step: number) {
    for (let line = 0; line < lines; line++) {
      for (let channel = 0; channel < 4; channel++) {
        const start = line * step + channel;
        let sum = 0;
        for (let x = -radius; x <= radius; x++) {
          sum += src[start + Math.max(0, Math.min(length - 1, x)) * stride];
        }
        for (let x = 0; x < length; x++) {
          dest[start + x * stride] = sum / (radius * 2 + 1);
          sum += src[start + Math.min(length - 1, x + radius + 1) * stride]
            - src[start + Math.max(0, x - radius) * stride];
        }
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    pass(pixels, scratch, width, height, 4, width * 4);
    pass(scratch, pixels, height, width, width * 4, 4);
  }
}

export async function blurWallpaper(source: Blob, amount: number): Promise<Blob> {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // Cap the working set independently of the camera resolution.
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    if (!longest) throw new Error("Empty wallpaper");
    const scale = Math.min(1, 640 / longest);
    const canvas = document.createElement("canvas");
    const w = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    const h = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No wallpaper canvas");
    ctx.drawImage(image, 0, 0, w, h);
    const frame = ctx.getImageData(0, 0, w, h);
    const radius = Math.max(1, Math.round(Math.max(w, h) * amount / 3000));
    blurPixels(frame.data, w, h, radius);
    ctx.putImageData(frame, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Wallpaper encoding failed")));
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
