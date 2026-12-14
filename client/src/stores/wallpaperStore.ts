import { create } from "zustand";
import { deleteWallpaper, uploadWallpaper } from "../api/profile";
import i18n from "../i18n";
import { themeScheme } from "../styles/themes";
import { blurWallpaper, type WallpaperEffects } from "../utils/wallpaperBlur";
import { cacheUploadedWallpaper, clearWallpaperCache, resolveWallpaper, wallpaperSource } from "../utils/wallpaperCache";
import { useAuthStore } from "./authStore";
import { useSettingsStore } from "./settingsStore";
import { useToastStore } from "./toastStore";

type Change = { type: "save"; file: File | null; effects: WallpaperEffects } | { type: "remove" };
type WallpaperState = {
  busy: boolean;
  apply: (change: Change) => Promise<"saved" | "uploaded" | undefined>;
};

// Settings can unmount while a request is pending. Serialize changes for the entire session.
export const useWallpaperStore = create<WallpaperState>((set, get) => ({
  busy: false,
  apply: async (change) => {
    const user = useAuthStore.getState().user;
    if (!user || get().busy) return;
    let current = true;
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (current && state.user?.id !== user.id) {
        // Logging back in with the same id must not revive this operation.
        current = false;
        set({ busy: false });
      }
    });
    set({ busy: true });
    const toast = useToastStore.getState().addToast;
    let errorKey = "wallpaperEffectsError";
    try {
      if (change.type === "remove") {
        errorKey = "wallpaperRemoveError";
        const res = await deleteWallpaper();
        if (!current) return;
        if (!res.success) {
          toast("error", i18n.t("settings:wallpaperRemoveError"));
          return;
        }
        useAuthStore.getState().updateUser({ wallpaper_url: null });
        await clearWallpaperCache();
        if (current) toast("success", i18n.t("settings:wallpaperRemoved"));
        return;
      }

      const { file, effects } = change;
      const { wallpaperEffects: saved, themeId } = useSettingsStore.getState();
      if (file) {
        // Prepare before uploading so a decode error cannot replace the original.
        const filtered = effects.blur ? await blurWallpaper(file, effects.blur) : null;
        if (!current) return;
        errorKey = "wallpaperUploadError";
        const res = await uploadWallpaper(file);
        if (!current) return;
        if (!res.success || !res.data) {
          toast("error", i18n.t("settings:wallpaperUploadError"));
          return;
        }
        const url = res.data.wallpaper_url;
        await cacheUploadedWallpaper(wallpaperSource(user.id, url), file, effects.blur, filtered);
        if (!current) return;
        useAuthStore.getState().updateUser({ wallpaper_url: url });
        const settings = useSettingsStore.getState();
        if (!settings.wallpaperEnabled) settings.setWallpaperEnabled(true);
      } else if (effects.blur && effects.blur !== saved.blur) {
        const photo = user.wallpaper_url ? wallpaperSource(user.id, user.wallpaper_url) : null;
        await resolveWallpaper(photo, themeScheme(themeId), effects.blur);
        if (!current) return;
      }
      const changed = effects.blur !== saved.blur || effects.intensity !== saved.intensity;
      if (changed && !useSettingsStore.getState().saveWallpaperEffects(effects)) {
        toast("error", i18n.t("settings:wallpaperEffectsError"));
        return file ? "uploaded" : undefined;
      }
      toast("success", i18n.t("settings:wallpaperUpdated"));
      return "saved";
    } catch {
      if (current) toast("error", i18n.t(`settings:${errorKey}`));
    } finally {
      unsubscribe();
      if (current) set({ busy: false });
    }
  },
}));
