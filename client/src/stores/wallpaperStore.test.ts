import { afterEach, expect, it, vi } from "vitest";
import * as profile from "../api/profile";
import type { User } from "../types";
import * as cache from "../utils/wallpaperCache";
import { DEFAULT_EFFECTS } from "../utils/wallpaperBlur";
import { useAuthStore } from "./authStore";
import { useSettingsStore } from "./settingsStore";
import { useWallpaperStore } from "./wallpaperStore";

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({ user: null });
});

it("ignores late deletion after re-login with the same id and keeps the new request locked", async () => {
  const user = { id: "u", wallpaper_url: "/photo" } as User;
  useAuthStore.setState({ user });
  let finish!: () => void;
  const remove = vi.spyOn(profile, "deleteWallpaper").mockImplementationOnce(
    () => new Promise((resolve) => { finish = () => resolve({ success: true }); }),
  );
  const clear = vi.spyOn(cache, "clearWallpaperCache").mockResolvedValue();
  const { apply } = useWallpaperStore.getState();
  const stale = apply({ type: "remove" });
  useAuthStore.setState({ user: null });
  useAuthStore.setState({ user: { ...user, wallpaper_url: "/new" } });
  let fail!: () => void;
  remove.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error("offline")); }));
  const active = apply({ type: "remove" });
  finish();
  await stale;
  expect(useAuthStore.getState().user?.wallpaper_url).toBe("/new");
  expect(clear).not.toHaveBeenCalled();
  expect(useWallpaperStore.getState().busy).toBe(true);
  await apply({ type: "remove" });
  expect(remove).toHaveBeenCalledTimes(2);
  fail();
  await active;
  expect(useWallpaperStore.getState().busy).toBe(false);
});

it("commits the uploaded file even if local effects need a retry", async () => {
  useAuthStore.setState({ user: { id: "u" } as User });
  const upload = vi.spyOn(profile, "uploadWallpaper").mockResolvedValue({ success: true, data: { wallpaper_url: "/new" } });
  vi.spyOn(cache, "cacheUploadedWallpaper").mockResolvedValue();
  const settings = useSettingsStore.getState();
  const save = vi.spyOn(settings, "saveWallpaperEffects").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { apply } = useWallpaperStore.getState();
  const effects = { ...DEFAULT_EFFECTS, intensity: 30 };
  const file = new File(["img"], "a.png");
  expect(await apply({ type: "save", file, effects })).toBe("uploaded");
  expect(useAuthStore.getState().user?.wallpaper_url).toBe("/new");
  expect(await apply({ type: "save", file: null, effects })).toBe("saved");
  expect(upload).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledTimes(2);
});
