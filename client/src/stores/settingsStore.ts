/**
 * Settings Store — settings modal + theme state management.
 *
 * Theme is synced to server via preferencesStore. On app load,
 * localStorage is used as immediate fallback; server preferences
 * override once fetched.
 */

import { create } from "zustand";
import {
  type CustomTheme, type ThemeSelection, DEFAULT_THEME, DEFAULT_LIGHT_THEME,
  isThemeId, isLegacyTheme, applyTheme, themeScheme, readCustomTheme, sameCustomTheme, themeFromPreset,
} from "../styles/themes";
import { DEFAULT_EFFECTS, type WallpaperEffects } from "../utils/wallpaperBlur";
import { applyMobileScheme } from "../utils/systemBars";
import { usePreferencesStore } from "./preferencesStore";
import { isCapacitor } from "../utils/constants";

const THEME_STORAGE_KEY = "mqvi_theme";
const CUSTOM_THEME_KEY = "mqvi_custom_theme";
const BLUR_STORAGE_KEY = "mqvi_blur_enabled";
const WALLPAPER_ENABLED_KEY = "mqvi_wallpaper_enabled";
const WALLPAPER_EFFECTS_KEY = "mqvi_wallpaper_effects";
const TRANSPARENT_KEY = "mqvi_transparent_bg";

function loadCustomTheme() {
  try {
    return readCustomTheme(JSON.parse(localStorage.getItem(CUSTOM_THEME_KEY) ?? "null"));
  } catch {
    return null;
  }
}

function loadPersistedTheme(custom: CustomTheme | null): ThemeSelection {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeId(stored) || (stored === "custom" && custom)) return stored;
  } catch {
    /* localStorage access error */
  }
  // The OS seeds a fresh native install once. Never sync this implicit choice to other devices.
  return isCapacitor() && window.matchMedia?.("(prefers-color-scheme: light)").matches
    ? DEFAULT_LIGHT_THEME
    : DEFAULT_THEME;
}

export function selectThemeScheme(state: Pick<SettingsState, "themeId" | "customTheme">) {
  return themeScheme(state.themeId, state.customTheme);
}

function applyDeviceTheme(id: ThemeSelection, custom: CustomTheme | null) {
  applyTheme(id, custom);
  applyMobileScheme(themeScheme(id, custom));
  try {
    if (custom) localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify(custom));
    else localStorage.removeItem(CUSTOM_THEME_KEY);
    localStorage.setItem(THEME_STORAGE_KEY, id);
  } catch {
    // The current session still works when storage is unavailable.
  }
}

function loadPersistedBlur(): boolean {
  // Capacitor (mobile WebView): blur is never worth the GPU cost here — it repaints per message
  // bubble and per keystroke. Force it OFF and ignore any stored preference (the toggle is hidden
  // on mobile too), so there is no way to turn it on.
  if (isCapacitor()) {
    return false;
  }
  try {
    const stored = localStorage.getItem(BLUR_STORAGE_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    /* localStorage access error */
  }
  // Heuristic default: disable blur on low-end hardware or when user requests reduced transparency
  if (typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency < 4) {
    return false;
  }
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches) {
    return false;
  }
  return true;
}

function loadPersistedWallpaperEnabled(): boolean {
  try {
    const stored = localStorage.getItem(WALLPAPER_ENABLED_KEY);
    if (stored === "0") return false;
  } catch {
    /* localStorage access error */
  }
  return true;
}

function loadWallpaperEffects(): WallpaperEffects {
  try {
    const raw = localStorage.getItem(WALLPAPER_EFFECTS_KEY);
    if (!raw) return DEFAULT_EFFECTS;
    const { blur, intensity } = JSON.parse(raw);
    const percent = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100;
    if (percent(blur) && (intensity === null || percent(intensity))) return { blur, intensity };
  } catch {
    // Invalid or inaccessible preferences use the original wallpaper.
  }
  return DEFAULT_EFFECTS;
}

function loadPersistedTransparent(): boolean {
  try {
    const stored = localStorage.getItem(TRANSPARENT_KEY);
    if (stored === "1") return true;
  } catch {
    /* localStorage access error */
  }
  return false;
}

type SettingsTab =
  | "profile"
  | "appearance"
  | "general"
  | "voice"
  | "security"
  | "encryption"
  | "server-general"
  | "channels"
  | "roles"
  | "members"
  | "invites"
  | "join-requests"
  | "platform"
  | "platform-servers"
  | "platform-users"
  | "platform-reports"
  | "platform-server-reports"
  | "platform-removed-stickers"
  | "platform-logs"
  | "platform-feedback"
  | "feedback"
  | "blocked-users"
  | "help";

type SettingsState = {
  isOpen: boolean;
  activeTab: SettingsTab;
  /** False when settings was opened to browse rather than to reach a specific section. */
  openedAtTab: boolean;
  themeId: ThemeSelection;
  customTheme: CustomTheme | null;
  saveCustomTheme: (theme: CustomTheme) => Promise<boolean>;
  blurEnabled: boolean;
  wallpaperEnabled: boolean;
  wallpaperEffects: WallpaperEffects;
  saveWallpaperEffects: (effects: WallpaperEffects) => boolean;
  /** Transparent window background — desktop shows through */
  transparentBackground: boolean;
  /** Live preview blob URL — applied to the app background without persisting. */
  pendingWallpaperPreviewUrl: string | null;

  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
  setActiveTab: (tab: SettingsTab) => void;
  setTheme: (id: ThemeSelection) => void;
  setBlurEnabled: (enabled: boolean) => void;
  setWallpaperEnabled: (enabled: boolean) => void;
  setTransparentBackground: (enabled: boolean) => void;
  setPendingWallpaperPreviewUrl: (url: string | null) => void;
  /** Apply theme from server preferences (no re-sync to server) */
  applyFromServer: (themeId: unknown, custom?: unknown) => void;
};

export type { SettingsTab };

const storedCustom = loadCustomTheme();
const initialTheme = loadPersistedTheme(storedCustom);
const initialCustom = isLegacyTheme(initialTheme) ? themeFromPreset(initialTheme) : storedCustom;
const initialBlur = loadPersistedBlur();
const initialWallpaperEnabled = loadPersistedWallpaperEnabled();
const initialTransparent = loadPersistedTransparent();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  isOpen: false,
  activeTab: "profile",
  openedAtTab: false,
  themeId: initialTheme,
  customTheme: initialCustom,
  blurEnabled: initialBlur,
  wallpaperEnabled: initialWallpaperEnabled,
  wallpaperEffects: loadWallpaperEffects(),
  saveWallpaperEffects: (effects) => {
    try {
      localStorage.setItem(WALLPAPER_EFFECTS_KEY, JSON.stringify(effects));
    } catch {
      return false;
    }
    set({ wallpaperEffects: effects });
    return true;
  },
  transparentBackground: initialTransparent,
  pendingWallpaperPreviewUrl: null,

  openSettings: (tab) =>
    set({ isOpen: true, activeTab: tab ?? "profile", openedAtTab: tab !== undefined }),
  closeSettings: () => set({ isOpen: false, openedAtTab: false, activeTab: "profile", pendingWallpaperPreviewUrl: null }),
  setActiveTab: (tab) => set({ activeTab: tab }),

  setTheme: (id) => {
    const { themeId, customTheme } = get();
    if (id === "custom" && !customTheme) return;
    applyDeviceTheme(id, customTheme);
    set({ themeId: id });
    // Keep a retired palette available on other devices after the first preset switch.
    usePreferencesStore.getState().set(isLegacyTheme(themeId) || id === "custom"
      ? { theme: id, custom_theme: customTheme }
      : { theme: id });
  },

  saveCustomTheme: async (draft) => {
    const custom = readCustomTheme(draft);
    if (!custom) return false;
    const { themeId, customTheme } = get();
    if (customTheme && sameCustomTheme(custom, customTheme)) {
      if (themeId !== "custom" && !isLegacyTheme(themeId)) get().setTheme("custom");
      return true;
    }
    const saved = await usePreferencesStore.getState().saveCustomTheme(custom);
    if (!saved) return false;
    applyDeviceTheme("custom", custom);
    set({ themeId: "custom", customTheme: custom });
    return true;
  },

  setBlurEnabled: (enabled) => {
    // Blur stays off on mobile no matter what — nothing can turn it on there.
    const eff = isCapacitor() ? false : enabled;
    try {
      localStorage.setItem(BLUR_STORAGE_KEY, eff ? "1" : "0");
    } catch {
      /* localStorage full or inaccessible */
    }
    set({ blurEnabled: eff });
  },

  setWallpaperEnabled: (enabled) => {
    try {
      localStorage.setItem(WALLPAPER_ENABLED_KEY, enabled ? "1" : "0");
    } catch {
      /* localStorage full or inaccessible */
    }
    set({ wallpaperEnabled: enabled });
  },

  setTransparentBackground: (enabled) => {
    try {
      localStorage.setItem(TRANSPARENT_KEY, enabled ? "1" : "0");
    } catch {
      /* localStorage full or inaccessible */
    }
    // Sync to Electron app settings (requires restart to take effect)
    if (window.electronAPI?.setAppSetting) {
      window.electronAPI.setAppSetting("transparentBackground", enabled);
    }
    // When enabling transparent, disable wallpaper
    if (enabled) {
      try { localStorage.setItem(WALLPAPER_ENABLED_KEY, "0"); } catch { /* */ }
      set({ transparentBackground: true, wallpaperEnabled: false });
    } else {
      set({ transparentBackground: enabled });
    }
  },

  setPendingWallpaperPreviewUrl: (url) => set({ pendingWallpaperPreviewUrl: url }),

  applyFromServer: (themeId, value) => {
    // A new account without preferences must not inherit another account's saved slot.
    if (themeId == null && get().customTheme && !isLegacyTheme(get().themeId)) {
      const id = get().themeId === "custom" ? DEFAULT_THEME : get().themeId;
      applyDeviceTheme(id, null);
      set({ themeId: id, customTheme: null });
      return;
    }
    if (typeof themeId !== "string" || (!isThemeId(themeId) && themeId !== "custom")) return;
    const customTheme = isLegacyTheme(themeId) ? themeFromPreset(themeId) : readCustomTheme(value);
    if (themeId === "custom" && !customTheme) return;
    applyDeviceTheme(themeId, customTheme);
    set({ themeId, customTheme });
  },
}));

// Apply persisted theme on module load
applyDeviceTheme(initialTheme, initialCustom);
