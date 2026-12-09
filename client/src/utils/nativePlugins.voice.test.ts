/** Which platforms run channel voice in the native room. */
import { describe, it, expect, vi } from "vitest";

const platform = vi.hoisted(() => ({ capacitor: true, name: "android" }));
vi.mock("./constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./constants")>()),
  isCapacitor: () => platform.capacitor,
  getCapacitorPlatform: () => platform.name,
}));

import { usesNativeVoice } from "./nativePlugins";

describe("usesNativeVoice", () => {
  // The WebView stopped the call with the screen off on Android (measured, 2026-12-07).
  it("should run voice natively in the Android app", () => {
    platform.capacitor = true;
    platform.name = "android";

    expect(usesNativeVoice()).toBe(true);
  });

  it("should run voice natively in the iOS app", () => {
    platform.capacitor = true;
    platform.name = "ios";

    expect(usesNativeVoice()).toBe(true);
  });

  it("should keep voice in the page on the web and the desktop app", () => {
    platform.capacitor = false;
    platform.name = "web";

    expect(usesNativeVoice()).toBe(false);
  });
});
