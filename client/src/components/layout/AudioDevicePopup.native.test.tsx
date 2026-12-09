/** In the mobile apps voice runs natively and ignores the page's device choice (review 2026-12-09). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
const native = vi.hoisted(() => ({ voice: false }));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  usesNativeVoice: () => native.voice,
}));

import AudioDevicePopup from "./AudioDevicePopup";
import { useAudioDeviceStore } from "../../stores/audioDeviceStore";

function open(kind: "input" | "output") {
  render(<AudioDevicePopup kind={kind} anchorEl={document.createElement("button")} onClose={() => {}} />);
}

beforeEach(() => {
  native.voice = false;
  useAudioDeviceStore.setState({
    devices: [{ kind: "audioinput", deviceId: "mic-1", label: "USB Mic" }],
    ensureListed: vi.fn(async () => {}),
  });
});

describe("AudioDevicePopup in the mobile apps", () => {
  it("should offer no device list, since the native engines would not follow it", () => {
    native.voice = true;
    open("input");
    expect(screen.queryByText("inputDevice")).toBeNull();
    expect(useAudioDeviceStore.getState().ensureListed).not.toHaveBeenCalled();
  });

  it("should keep the sliders, which the native engines do follow", () => {
    native.voice = true;
    open("input");
    expect(screen.getByText("micSensitivity")).toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(2);
  });

  it("should still list devices on the web and the desktop app", () => {
    open("input");
    expect(screen.getByText("inputDevice")).toBeInTheDocument();
  });
});
