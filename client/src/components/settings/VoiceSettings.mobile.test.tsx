import { Capacitor } from "@capacitor/core";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../i18n";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAudioDeviceStore } from "../../stores/audioDeviceStore";
import { useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import { effectiveInputMode } from "../../audio/voiceInputMode";
import VoiceSettings from "./VoiceSettings";

vi.mock("@sapphi-red/web-noise-suppressor", () => ({}));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useVoiceStore.setState({ inputMode: "push_to_talk" });
  useAudioDeviceStore.setState({ ensureListed: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["ios", "android"])("shows one idle route on %s and keeps the synced desktop mode", (platform) => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue(platform);
  useNativeAudioRouteStore.setState({ route: {
    generation: 0, revision: 0, status: "idle", currentId: null, pendingId: null,
    preferred: { kind: "bluetooth", id: null }, devices: [],
  } });
  render(<VoiceSettings />);
  expect(screen.getByText("Audio device")).toBeInTheDocument();
  expect(screen.getByText("Saved · Bluetooth headset")).toBeInTheDocument();
  expect(screen.getByText("Choose a device during a call.")).toBeInTheDocument();
  expect(screen.queryByText("Input Device")).toBeNull();
  expect(screen.queryByText("Output Device")).toBeNull();
  expect(useAudioDeviceStore.getState().ensureListed).not.toHaveBeenCalled();
  expect(screen.queryByText("Input Mode")).toBeNull();
  expect(screen.queryByText("Push to Talk")).toBeNull();
  expect(screen.queryByText("Keyboard Shortcuts")).toBeNull();
  expect(screen.getByText("Mic Sensitivity")).toBeInTheDocument();
  expect(effectiveInputMode(useVoiceStore.getState())).toBe("voice_activity");
  expect(useVoiceStore.getState().inputMode).toBe("push_to_talk");
});

it("keeps the desktop input mode and key bindings", () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
  render(<VoiceSettings />);
  expect(screen.getByText("Input Device")).toBeInTheDocument();
  expect(screen.getByText("Output Device")).toBeInTheDocument();
  expect(useAudioDeviceStore.getState().ensureListed).toHaveBeenCalledWith(true);
  expect(screen.getByText("Input Mode")).toBeInTheDocument();
  expect(screen.getByText("Push to Talk")).toBeInTheDocument();
  expect(screen.getByText("Keyboard Shortcuts")).toBeInTheDocument();
  expect(screen.queryByText("Mic Sensitivity")).toBeNull();
});
