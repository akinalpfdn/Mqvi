// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { blurPixels, blurWallpaper, DEFAULT_EFFECTS, wallpaperIntensity } from "./wallpaperBlur";
import { cacheUploadedWallpaper, clearWallpaperCache, resolveWallpaper, wallpaperSource } from "./wallpaperCache";

vi.mock("./constants", () => ({ isCapacitor: () => false, resolveAssetUrl: (path: string) => path }));
vi.mock("./wallpaperBlur", async (load) => ({
  ...await load<typeof import("./wallpaperBlur")>(),
  blurWallpaper: vi.fn(async () => new Blob(["filtered"])),
}));

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("uses the original wallpaper and scheme-specific photo wash until customized", async () => {
  expect(wallpaperIntensity(DEFAULT_EFFECTS, false, "light")).toBe(100);
  expect(wallpaperIntensity(DEFAULT_EFFECTS, true, "light")).toBe(22);
  expect(wallpaperIntensity(DEFAULT_EFFECTS, true, "dark")).toBe(45);
  expect(wallpaperIntensity({ blur: 0, intensity: 0 }, true, "dark")).toBe(0);
  expect(await resolveWallpaper(null, "dark", 0)).toBeNull();
  expect(blurWallpaper).not.toHaveBeenCalled();
});

it("keeps separate light and dark renders, reusing them until the blur changes", async () => {
  await resolveWallpaper(null, "light", 30);
  await resolveWallpaper(null, "dark", 30);
  expect(await (await resolveWallpaper(null, "light", 30))?.text()).toBe("filtered");
  expect(blurWallpaper).toHaveBeenCalledTimes(2);
  await resolveWallpaper(null, "light", 60);
  expect(blurWallpaper).toHaveBeenCalledTimes(3);
});

const path = "https://test.example/api/files/wallpapers/u/a.png";
const photo = wallpaperSource("u", path + "?exp=1&sig=old");
const renewed = wallpaperSource("u", path + "?exp=2&sig=new");

it("keeps the original for reset and never substitutes a previous photo on download failure", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  await cacheUploadedWallpaper(photo, new Blob(["photo"]), 40, new Blob(["soft"]));
  expect(await (await resolveWallpaper(photo, "dark", 40))?.text()).toBe("soft");
  expect(await (await resolveWallpaper(photo, "light", 0))?.text()).toBe("photo");
  expect(fetch).not.toHaveBeenCalled();
  await expect(resolveWallpaper(wallpaperSource("u", path + ".new"), "dark", 40)).rejects.toThrow("offline");
  await clearWallpaperCache();
  await expect(resolveWallpaper(photo, "dark", 40)).rejects.toThrow("offline");
});

it("smooths both axes without introducing transparent borders", () => {
  const pixels = new Uint8ClampedArray(7 * 7 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i + 1] = 120;
    pixels[i + 3] = 255;
  }
  pixels[24 * 4] = 255;
  blurPixels(pixels, 7, 7, 1);
  expect(pixels[24 * 4]).toBeLessThan(255);
  expect(pixels[23 * 4]).toBeGreaterThan(0);
  expect(pixels[17 * 4]).toBe(pixels[23 * 4]);
  for (let i = 0; i < pixels.length; i += 4) {
    expect(pixels[i + 1]).toBe(120);
    expect(pixels[i + 3]).toBe(255);
  }
});

it("reuses originals and renders across signature renewals only for the same owner, server and file", async () => {
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  await cacheUploadedWallpaper(photo, new Blob(["original"]), 45, new Blob(["blurred"]));
  expect(await (await resolveWallpaper(renewed, "dark", 45))?.text()).toBe("blurred");
  expect(await (await resolveWallpaper(renewed, "light", 0))?.text()).toBe("original");
  expect(blurWallpaper).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  for (const other of [
    wallpaperSource("v", renewed.url),
    wallpaperSource("u", renewed.url.replace("test.example", "live.example")),
    wallpaperSource("u", renewed.url.replace("a.png", "b.png")),
    wallpaperSource("u", renewed.url + "&version=2"),
  ]) {
    await expect(resolveWallpaper(other, "light", 45)).rejects.toThrow("offline");
    expect(fetch).toHaveBeenLastCalledWith(other.url, { credentials: "include" });
  }
});

it("does not restore a cleared original or render when a download completes late", async () => {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { finish = resolve; });
  const fetch = vi.fn().mockReturnValueOnce(response).mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  const work = resolveWallpaper(photo, "dark", 40);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  await clearWallpaperCache();
  finish(new Response("original"));
  await work;
  await expect(resolveWallpaper(renewed, "dark", 40)).rejects.toThrow("offline");
});
