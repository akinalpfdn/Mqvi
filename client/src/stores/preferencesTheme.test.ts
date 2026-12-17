import { afterEach, expect, it, vi } from "vitest";
import * as api from "../api/preferences";
import { themeFromPreset } from "../styles/themes";
import { usePreferencesStore } from "./preferencesStore";
import { useSettingsStore } from "./settingsStore";

vi.mock("./sidebarStore", () => ({ useSidebarStore: {} }));
vi.mock("./voiceStore", () => ({ useVoiceStore: {} }));

const response = (data: Record<string, unknown>) => ({
  success: true, data: { data, user_id: "test", updated_at: "" },
});
function deferred() {
  let finish!: (result: ReturnType<typeof response>) => void;
  const promise = new Promise<ReturnType<typeof response>>((resolve) => { finish = resolve; });
  return { promise, finish };
}

const custom = { ...themeFromPreset("porcelain"), primary: "#AA1177" };
const prefs = usePreferencesStore.getState;
const settings = useSettingsStore.getState;

afterEach(() => {
  prefs().reset();
  settings().applyFromServer("midnight");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("orders pending preset changes before a custom save and ignores an older startup response", async () => {
  const loading = deferred();
  vi.spyOn(api, "getPreferences").mockReturnValue(loading.promise);
  const first = deferred();
  const patch = vi.spyOn(api, "updatePreferences")
    .mockReturnValueOnce(first.promise).mockResolvedValue(response({}));
  const startup = prefs().fetchAndApply();
  settings().setTheme("pineCoral");
  const save = settings().saveCustomTheme(custom);
  expect(patch).toHaveBeenCalledTimes(1);
  expect(settings().themeId).toBe("pineCoral");
  first.finish(response({ theme: "pineCoral" }));
  expect(await save).toBe(true);
  expect(patch).toHaveBeenLastCalledWith({ theme: "custom", custom_theme: custom }, expect.any(AbortSignal));
  loading.finish(response({ theme: "midnight" }));
  await startup;
  expect(settings().themeId).toBe("custom");
  expect(prefs().data.custom_theme).toEqual(custom);
});

it("does not send a queued save or apply a stale response after logout", async () => {
  const first = deferred();
  const patch = vi.spyOn(api, "updatePreferences").mockReturnValue(first.promise);
  const save = settings().saveCustomTheme(custom);
  const queued = settings().saveCustomTheme(themeFromPreset("midnight"));
  prefs().reset();
  settings().applyFromServer("wisteria");
  first.finish(response({ theme: "custom", custom_theme: custom }));
  expect(await save).toBe(false);
  expect(await queued).toBe(false);
  expect(patch).toHaveBeenCalledTimes(1);
  expect(settings().themeId).toBe("wisteria");
  expect(prefs().data).toEqual({});
});

it("restores the custom slot even if another device last selected a preset", async () => {
  vi.spyOn(api, "getPreferences")
    .mockResolvedValueOnce(response({ theme: "aurora", custom_theme: custom }))
    .mockResolvedValueOnce(response({}));
  await prefs().fetchAndApply();
  expect(settings().customTheme).toEqual(custom);
  expect(settings().themeId).toBe("aurora");
  prefs().reset();
  await prefs().fetchAndApply();
  expect(settings().customTheme).toBeNull();
});

it("protects the new theme against a reconnect read started during the save", async () => {
  const saving = deferred();
  const reading = deferred();
  vi.spyOn(api, "updatePreferences").mockReturnValue(saving.promise);
  vi.spyOn(api, "getPreferences").mockReturnValueOnce(reading.promise)
    .mockResolvedValue(response({ theme: "aurora", custom_theme: custom }));
  const save = settings().saveCustomTheme(custom);
  const reconnect = prefs().fetchAndApply();
  saving.finish(response({}));
  expect(await save).toBe(true);
  reading.finish(response({ theme: "midnight", other: true }));
  await reconnect;
  expect(settings().themeId).toBe("custom");
  expect(prefs().data).toMatchObject({ theme: "custom", custom_theme: custom, other: true });
  await prefs().fetchAndApply();
  expect(settings().themeId).toBe("aurora");
});

it("does not roll back a locally selected theme during debounce or sync", async () => {
  vi.useFakeTimers();
  const patch = deferred();
  vi.spyOn(api, "updatePreferences").mockReturnValue(patch.promise);
  vi.spyOn(api, "getPreferences").mockResolvedValue(response({ theme: "midnight" }));
  settings().setTheme("pineCoral");
  await prefs().fetchAndApply();
  await vi.advanceTimersByTimeAsync(1000);
  await prefs().fetchAndApply();
  patch.finish(response({}));
  expect(settings().themeId).toBe("pineCoral");
  expect(prefs().data.theme).toBe("pineCoral");
});

it("releases the writer even when the transport ignores abort and later succeeds", async () => {
  vi.useFakeTimers();
  const stalled = deferred();
  const patch = vi.spyOn(api, "updatePreferences").mockReturnValueOnce(stalled.promise)
    .mockResolvedValue(response({}));
  const first = settings().saveCustomTheme(custom);
  prefs().set({ sidebar_expanded: false });
  await vi.advanceTimersByTimeAsync(15_000);
  expect(patch.mock.calls[0][1]?.aborted).toBe(true);
  expect(await first).toBe(false);
  expect(patch).toHaveBeenCalledTimes(2);
  stalled.finish(response({}));
  await vi.advanceTimersByTimeAsync(0);
  expect(settings().themeId).not.toBe("custom");
});

it("flushes expired and still debouncing changes once under the outgoing account", async () => {
  vi.useFakeTimers();
  const first = deferred();
  const patch = vi.spyOn(api, "updatePreferences").mockReturnValueOnce(first.promise)
    .mockResolvedValue(response({}));
  prefs().set({ voice_settings: { muted: true } });
  await vi.advanceTimersByTimeAsync(1000);
  prefs().set({ sidebar_expanded: false, theme: "aurora" });
  await vi.advanceTimersByTimeAsync(1000);
  const queued = settings().saveCustomTheme(custom);
  prefs().set({ theme: "wisteria" });
  prefs().reset();
  expect(patch.mock.calls[1][0]).toEqual({ sidebar_expanded: false, theme: "wisteria" });
  first.finish(response({}));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await queued).toBe(false);
  expect(patch).toHaveBeenCalledTimes(2);
  expect(prefs().data).toEqual({});
});

it("allows an explicit save after a stalled voice preference times out", async () => {
  vi.useFakeTimers();
  const patch = vi.spyOn(api, "updatePreferences").mockReturnValueOnce(deferred().promise)
    .mockResolvedValue(response({}));
  prefs().set({ voice_settings: { muted: false } });
  const save = settings().saveCustomTheme(custom);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(patch.mock.calls[0][1].aborted).toBe(true);
  expect(await save).toBe(true);
  expect(settings().themeId).toBe("custom");
});
