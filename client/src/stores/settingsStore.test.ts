import { afterEach, expect, it, vi } from "vitest";

const device = vi.hoisted(() => ({
  platform: "web",
  status: vi.fn(async () => {}),
  bars: vi.fn(async () => {}),
  keyboard: vi.fn(async () => {}),
  sync: vi.fn(),
}));

vi.mock("../utils/constants", () => ({
  isCapacitor: () => device.platform === "android" || device.platform === "ios",
  getCapacitorPlatform: () => device.platform,
}));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: device.status }, Style: { Light: "LIGHT", Dark: "DARK" },
}));
vi.mock("@capacitor/core", () => ({
  SystemBars: { setStyle: device.bars }, SystemBarsStyle: { Light: "LIGHT", Dark: "DARK" },
}));
vi.mock("@capacitor/keyboard", () => ({
  Keyboard: { setStyle: device.keyboard }, KeyboardStyle: { Light: "LIGHT", Dark: "DARK" },
}));
vi.mock("./preferencesStore", () => ({
  usePreferencesStore: { getState: () => ({ set: device.sync }) },
}));

async function boot(platform: string, light: boolean) {
  vi.resetModules();
  device.platform = platform;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-color-scheme: light)" && light,
  }));
  return (await import("./settingsStore")).useSettingsStore;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  localStorage.removeItem("mqvi_theme");
  localStorage.removeItem("mqvi_custom_theme");
  localStorage.removeItem("mqvi_wallpaper_enabled");
});

it.each(["android", "ios"])("seeds %s once, then keeps the device choice until explicitly changed", async (os) => {
  const store = await boot(os, true);
  expect(store.getState().themeId).toBe("porcelain");
  expect(device.status).toHaveBeenCalledWith({ style: "LIGHT" });
  expect(os === "ios" ? device.keyboard : device.bars).toHaveBeenCalledWith({ style: "LIGHT" });
  const restarted = await boot(os, false);
  expect(restarted.getState().themeId).toBe("porcelain");
  expect(device.sync).not.toHaveBeenCalled();
  restarted.getState().setTheme("obsidianRose");
  expect(device.status).toHaveBeenLastCalledWith({ style: "DARK" });
  expect(device.sync).toHaveBeenCalledWith({ theme: "obsidianRose" });
  expect((await boot(os, true)).getState().themeId).toBe("obsidianRose");
});

it.each(["web", "electron"])("defaults to Midnight Ink on %s even on a light OS", async (platform) => {
  const store = await boot(platform, true);
  expect(store.getState().themeId).toBe("midnight");
  expect(store.getState().wallpaperEnabled).toBe(true);
  expect(device.status).not.toHaveBeenCalled();
  expect(device.sync).not.toHaveBeenCalled();
});

it("restores legacy and synced themes without changing wallpaper or echoing an update", async () => {
  localStorage.setItem("mqvi_theme", "ocean");
  localStorage.setItem("mqvi_wallpaper_enabled", "0");
  const store = await boot("android", true);
  expect(store.getState().themeId).toBe("ocean");
  store.getState().applyFromServer("wisteria");
  store.getState().applyFromServer("toString");
  expect(store.getState().themeId).toBe("wisteria");
  expect(document.documentElement.dataset.scheme).toBe("light");
  expect(localStorage.getItem("mqvi_theme")).toBe("wisteria");
  expect(store.getState().wallpaperEnabled).toBe(false);
  expect(device.sync).not.toHaveBeenCalled();
});

it("uses Midnight Ink for a dark phone and tolerates unavailable storage", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  const store = await boot("android", false);
  expect(store.getState().themeId).toBe("midnight");
  store.getState().setTheme("lemonGrove");
  expect(store.getState().themeId).toBe("lemonGrove");
});

it.each(["android", "ios"])("restores synced custom colors and system chrome on %s after restart", async (platform) => {
  const store = await boot(platform, false);
  const { themeFromPreset } = await import("../styles/themes");
  const custom = { ...themeFromPreset("mintLeaf"), primary: "#244CA1" };
  store.getState().applyFromServer("custom", custom);
  expect(device.status).toHaveBeenLastCalledWith({ style: "LIGHT" });
  expect((await boot(platform, false)).getState().customTheme).toEqual(custom);
  expect(document.documentElement.style.getPropertyValue("--primary")).toBe("#244CA1");
  expect(device.sync).not.toHaveBeenCalled();
  store.getState().applyFromServer("custom", { ...custom, base: "red" });
  expect(store.getState().customTheme).toEqual(custom);
  store.getState().applyFromServer("pineCoral", custom);
  expect((await boot(platform, false)).getState().customTheme).toEqual(custom);
  expect(document.documentElement.dataset.scheme).toBe("dark");
});

it("falls back on corrupt custom data without rendering an empty palette", async () => {
  localStorage.setItem("mqvi_theme", "custom");
  localStorage.setItem("mqvi_custom_theme", "{");
  const store = await boot("ios", true);
  expect(store.getState().themeId).toBe("porcelain");
  expect(store.getState().customTheme).toBeNull();
});
