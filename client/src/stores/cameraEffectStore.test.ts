import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CAMERA_EFFECTS } from "../camera/cameraEffects";
import en from "../i18n/locales/en/voice.json";
import tr from "../i18n/locales/tr/voice.json";

beforeEach(() => { vi.resetModules(); localStorage.clear(); });
afterEach(() => { localStorage.clear(); });
const load = async () => (await import("./cameraEffectStore")).useCameraEffectStore;

it("should remember the choice on this device", async () => {
  (await load()).getState().setEffect("library");
  vi.resetModules();
  expect((await load()).getState().effect).toBe("library");
});

it("should start without an effect when none was ever chosen", async () => {
  expect((await load()).getState().effect).toBe("none");
});

it("should keep the room hidden when the saved background no longer exists", async () => {
  localStorage.setItem("mqvi_camera_effect", "removed-background");
  expect((await load()).getState().effect).toBe("blur");
});

it.each([["en", en], ["tr", tr]])("should name every effect in %s", (_, texts) => {
  for (const effect of CAMERA_EFFECTS) expect(texts).toHaveProperty([`cameraEffect_${effect}`]);
});
