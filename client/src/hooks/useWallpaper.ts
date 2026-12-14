import { useEffect } from "react";
import { useAuthStore } from "../stores/authStore";
import { useSettingsStore } from "../stores/settingsStore";
import { themeScheme } from "../styles/themes";
import { wallpaperIntensity } from "../utils/wallpaperBlur";
import { resolveWallpaper, wallpaperSource } from "../utils/wallpaperCache";

// Only the authenticated layout owns the background and its temporary object URLs.
export function useWallpaper() {
  const userId = useAuthStore((s) => s.user?.id);
  const path = useAuthStore((s) => s.user?.wallpaper_url);
  const enabled = useSettingsStore((s) => s.wallpaperEnabled);
  const preview = useSettingsStore((s) => s.pendingWallpaperPreviewUrl);
  const scheme = useSettingsStore((s) => themeScheme(s.themeId));
  const effects = useSettingsStore((s) => s.wallpaperEffects);
  const custom = !!(path || preview);
  const intensity = wallpaperIntensity(effects, custom, scheme);

  useEffect(() => {
    const body = document.body;
    body.classList.toggle("show-wallpaper", enabled || !!preview);
    body.style.setProperty("--wallpaper-opacity", String(1 - intensity / 100));
    return () => {
      body.classList.remove("show-wallpaper");
      body.style.removeProperty("--wallpaper-opacity");
    };
  }, [enabled, preview, intensity]);

  useEffect(() => {
    const style = document.body.style;
    const show = (src: string) => {
      const fit = custom ? "center / cover" : "var(--wallpaper-fit)";
      style.setProperty("--wallpaper-image", `url("${src}") ${fit} no-repeat`);
    };
    let cancelled = false;
    let owned: string | undefined;
    if (preview) {
      show(preview);
    } else if (enabled && (path || effects.blur)) {
      resolveWallpaper(userId && path ? wallpaperSource(userId, path) : null, scheme, effects.blur).then((blob) => {
        if (!blob || cancelled) return;
        owned = URL.createObjectURL(blob);
        show(owned);
      }).catch(() => {
        // Keep the built-in artwork when the requested image cannot be loaded.
      });
    }
    return () => {
      cancelled = true;
      style.removeProperty("--wallpaper-image");
      if (owned) URL.revokeObjectURL(owned);
    };
  }, [enabled, preview, custom, userId, path, scheme, effects.blur]);
}
