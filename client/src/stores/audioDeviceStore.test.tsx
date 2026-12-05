/**
 * Device pickers list nothing themselves. Opening one listed the devices and opened a throwaway mic
 * for their names; during a call on macOS that disturbed the audio for half a second.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "@testing-library/react";

const media = vi.hoisted(() => ({
  enumerateDevices: vi.fn(),
  getUserMedia: vi.fn(),
  listeners: [] as Array<() => void>,
}));
Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: {
    enumerateDevices: media.enumerateDevices,
    getUserMedia: media.getUserMedia,
    addEventListener: (type: string, fn: () => void) => {
      if (type === "devicechange") media.listeners.push(fn);
    },
    removeEventListener: () => {},
  },
});

import { useAudioDeviceStore } from "./audioDeviceStore";
import { useVoiceStore } from "./voiceStore";
import { useP2PCallStore } from "./p2pCallStore";
import AudioDevicePopup from "../components/layout/AudioDevicePopup";

const named = [
  { kind: "audioinput", deviceId: "default", label: "Default - MacBook Mic", groupId: "g1" },
  { kind: "audiooutput", deviceId: "default", label: "Default - AirPods", groupId: "g2" },
  { kind: "videoinput", deviceId: "cam", label: "Camera", groupId: "g3" },
];
const unnamed = named.map((d) => ({ ...d, label: "" }));

async function settle() {
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  media.enumerateDevices.mockReset().mockResolvedValue(named);
  media.getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] });
  useAudioDeviceStore.setState({ devices: [] });
  useVoiceStore.setState({ currentVoiceChannelId: null });
  useP2PCallStore.setState({ activeCall: null });
});

describe("the audio device list", () => {
  it("should list the audio devices once, with their names", async () => {
    await useAudioDeviceStore.getState().ensureListed();
    await useAudioDeviceStore.getState().ensureListed();

    expect(media.enumerateDevices).toHaveBeenCalledTimes(1);
    expect(useAudioDeviceStore.getState().devices.map((d) => d.label)).toEqual(["Default - MacBook Mic", "Default - AirPods"]);
  });

  it("should open the mic once for the names outside a call", async () => {
    media.enumerateDevices.mockResolvedValueOnce(unnamed);
    await useAudioDeviceStore.getState().refresh();

    await useAudioDeviceStore.getState().ensureListed();

    expect(media.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a voice call", () => useVoiceStore.setState({ currentVoiceChannelId: "vc" })],
    ["a direct call", () => useP2PCallStore.setState({ activeCall: { id: "c1" } as never })],
  ])("should never open the mic during %s", async (_name, startCall) => {
    startCall();
    media.enumerateDevices.mockResolvedValueOnce(unnamed);
    await useAudioDeviceStore.getState().refresh();

    await useAudioDeviceStore.getState().ensureListed();

    expect(media.getUserMedia).not.toHaveBeenCalled();
  });

  it("should list again when the devices change", async () => {
    await useAudioDeviceStore.getState().ensureListed();
    media.enumerateDevices.mockResolvedValue([...named, { kind: "audioinput", deviceId: "airpods", label: "AirPods", groupId: "g2" }]);

    media.listeners.forEach((fn) => fn());
    await settle();

    expect(useAudioDeviceStore.getState().devices.map((d) => d.deviceId)).toContain("airpods");
  });
});

describe("the device picker", () => {
  it.each(["input", "output"] as const)("should list nothing when the %s picker opens", async (kind) => {
    await useAudioDeviceStore.getState().refresh();
    media.enumerateDevices.mockClear();
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);

    render(<AudioDevicePopup kind={kind} anchorEl={anchor} onClose={() => {}} />);
    await settle();

    expect(media.enumerateDevices).not.toHaveBeenCalled();
    expect(media.getUserMedia).not.toHaveBeenCalled();
  });
});
