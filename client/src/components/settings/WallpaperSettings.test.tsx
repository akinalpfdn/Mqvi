import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { useSettingsStore } from "../../stores/settingsStore";
import { useAuthStore } from "../../stores/authStore";
import { DEFAULT_EFFECTS } from "../../utils/wallpaperBlur";
import * as cache from "../../utils/wallpaperCache";
import * as profile from "../../api/profile";
import type { User } from "../../types";
import WallpaperSettings from "./WallpaperSettings";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  useAuthStore.setState({ user: { id: "test" } as User });
  useSettingsStore.setState({ wallpaperEnabled: true, wallpaperEffects: DEFAULT_EFFECTS, themeId: "midnight" });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem("mqvi_wallpaper_effects");
  vi.restoreAllMocks();
});

const change = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("slider", { name }), { target: { value } });

it("keeps sliders local through Cancel, renders on Save and resets only after confirmation", async () => {
  const resolve = vi.spyOn(cache, "resolveWallpaper").mockResolvedValue(new Blob());
  const upload = vi.spyOn(profile, "uploadWallpaper");
  render(<WallpaperSettings />);
  change("Blur", "35");
  change("Image intensity", "65");
  expect(resolve).not.toHaveBeenCalled();
  expect(localStorage.getItem("mqvi_wallpaper_effects")).toBeNull();
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.getByRole("slider", { name: "Blur" })).toHaveValue("0");
  change("Blur", "50");
  change("Image intensity", "30");
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(useSettingsStore.getState().wallpaperEffects).toEqual({ blur: 50, intensity: 30 }));
  expect(resolve).toHaveBeenCalledWith(null, "dark", 50);
  expect(upload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Reset to defaults"));
  expect(useSettingsStore.getState().wallpaperEffects.blur).toBe(50);
  await act(async () => { fireEvent.click(screen.getByText("Save")); });
  expect(useSettingsStore.getState().wallpaperEffects).toEqual(DEFAULT_EFFECTS);
  expect(resolve).toHaveBeenCalledOnce();
});

it("keeps the last good effects and the editable draft when processing fails", async () => {
  vi.spyOn(cache, "resolveWallpaper").mockRejectedValue(new Error("decode error"));
  render(<WallpaperSettings />);
  change("Blur", "75");
  fireEvent.click(screen.getByText("Save"));
  expect(await screen.findByText("Save")).toBeEnabled();
  expect(screen.getByRole("slider", { name: "Blur" })).toHaveValue("75");
  expect(useSettingsStore.getState().wallpaperEffects).toEqual(DEFAULT_EFFECTS);
});

it("keeps the pending save locked across remounts and reflects the result in the new panel", async () => {
  let finish!: (blob: Blob) => void;
  vi.spyOn(cache, "resolveWallpaper").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  useAuthStore.setState({ user: { id: "test", wallpaper_url: "/photo" } as User });
  vi.spyOn(cache, "resolveOriginal").mockRejectedValue(new Error("offline"));
  const first = render(<WallpaperSettings />);
  change("Blur", "45");
  fireEvent.click(screen.getByText("Save"));
  first.unmount();
  render(<WallpaperSettings />);
  expect(screen.getByText("Remove")).toBeDisabled();
  expect(screen.getByRole("slider", { name: "Blur" })).toBeDisabled();
  finish(new Blob());
  await waitFor(() => expect(screen.getByText("Remove")).toBeEnabled());
  expect(screen.getByRole("slider", { name: "Blur" })).toHaveValue("45");
});
