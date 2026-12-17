import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { useSettingsStore } from "../../stores/settingsStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import * as api from "../../api/preferences";
import { THEMES, themeFromPreset } from "../../styles/themes";
import AppearanceSettings from "./AppearanceSettings";

vi.mock("./WallpaperSettings", () => ({ default: () => null }));

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const open = () => fireEvent.click(button(/Custom theme/));
const hex = () => screen.getByRole("textbox");
const change = (value: string) => fireEvent.change(hex(), { target: { value } });
const root = document.documentElement;
const ok = { success: true, data: { user_id: "me", updated_at: "", data: {} } };

beforeEach(async () => {
  await i18n.changeLanguage("en");
  useSettingsStore.getState().applyFromServer("ocean");
  vi.spyOn(api, "updatePreferences").mockResolvedValue(ok);
  render(<AppearanceSettings />);
});
afterEach(() => {
  cleanup();
  usePreferencesStore.getState().reset();
  useSettingsStore.getState().applyFromServer("midnight");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps a retired palette in the custom slot, even after switching to a visible preset", async () => {
  expect(button(/Custom theme/)).toHaveAttribute("aria-pressed", "true");
  vi.useFakeTimers();
  fireEvent.click(button(/Obsidian Rose/));
  vi.mocked(api.updatePreferences).mockResolvedValue({ success: false, error: "offline" });
  open();
  expect(root.dataset.theme).toBe("custom");
  expect(api.updatePreferences).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(vi.mocked(api.updatePreferences).mock.calls[0][0]).toEqual({ theme: "custom", custom_theme: themeFromPreset("ocean") });
  for (const [key, value] of Object.entries(THEMES.ocean.colors)) {
    expect(root.style.getPropertyValue(key)).toBe(value);
  }
});

it("previews locally, keeps light and dark edits separate and cancels without writing", () => {
  open();
  change("FFBBAA");
  expect(document.querySelector(".custom-theme-sample")).toHaveStyle("--primary: #FFBBAA");
  expect(root.dataset.theme).toBe("ocean");
  fireEvent.click(button("Light"));
  expect(screen.getByRole("combobox")).toHaveValue("porcelain");
  fireEvent.click(button("Dark"));
  expect(hex()).toHaveValue("#FFBBAA");
  fireEvent.click(button("Reset colors"));
  expect(hex()).toHaveValue("#00D0FC");
  change("#DDEEAA");
  fireEvent.click(button("Cancel"));
  expect(api.updatePreferences).not.toHaveBeenCalled();
  open();
  expect(hex()).toHaveValue("#00D0FC");
});

it("blocks incomplete or unreadable colors and lets the user recover", () => {
  open();
  change("#A1");
  expect(button("Save")).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("HEX");
  change("#112830");
  expect(button("Save")).toBeDisabled();
  fireEvent.click(button("Reset colors"));
  fireEvent.click(button("Text"));
  change("#182F37");
  expect(button("Save")).toBeDisabled();
  change("#FFFFFF");
  expect(button("Save")).toBeEnabled();
});

it("keeps a failed save editable and applies only the acknowledged light palette", async () => {
  vi.mocked(api.updatePreferences).mockResolvedValueOnce({ success: false, error: "offline" });
  open();
  fireEvent.click(button("Light"));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "wisteria" } });
  change("#883399");
  fireEvent.click(button("Save"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save");
  expect(root.dataset.theme).toBe("ocean");
  expect(hex()).toHaveValue("#883399");
  fireEvent.click(button("Save"));
  await waitFor(() => expect(root.dataset.scheme).toBe("light"));
  expect(root.style.getPropertyValue("--primary")).toBe("#883399");
  expect(root).toHaveAttribute("data-custom-colors");
  expect(api.updatePreferences).toHaveBeenCalledTimes(2);
  fireEvent.click(button(/Obsidian Rose/));
  expect(root).not.toHaveAttribute("data-custom-colors");
  fireEvent.click(button("Edit"));
  expect(root.dataset.theme).toBe("obsidianRose");
  expect(hex()).toHaveValue("#883399");
});

it("unlocks the draft on timeout and allows another save", async () => {
  vi.useFakeTimers();
  vi.mocked(api.updatePreferences).mockReturnValueOnce(new Promise(() => {}));
  open();
  change("#FFBB88");
  fireEvent.click(button("Save"));
  expect(button("Cancel")).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(button("Cancel")).toBeEnabled();
  expect(hex()).toHaveValue("#FFBB88");
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t save");
  await act(async () => { fireEvent.click(button("Save")); });
  expect(root.style.getPropertyValue("--primary")).toBe("#FFBB88");
});
