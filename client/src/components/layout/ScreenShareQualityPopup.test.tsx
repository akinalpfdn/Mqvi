/**
 * On the web a running share cannot be restarted without the browser re-opening its source picker,
 * so the quality is locked while sharing there. Electron restarts the share in place and stays open.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

import ScreenShareQualityPopup from "./ScreenShareQualityPopup";
import { useVoiceStore } from "../../stores/voiceStore";

type ElectronWindow = { electronAPI?: object };

function open() {
  render(<ScreenShareQualityPopup anchorEl={document.createElement("button")} onClose={() => {}} />);
  return screen.getAllByRole("button");
}

beforeEach(() => {
  useVoiceStore.setState({ screenShareQuality: "720p", isStreaming: false });
});

afterEach(() => {
  delete (window as unknown as ElectronWindow).electronAPI;
});

describe("ScreenShareQualityPopup", () => {
  it("should lock the quality while a web share runs, and say why", () => {
    useVoiceStore.setState({ isStreaming: true });

    const options = open();

    expect(options.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByText("screenShareQualityLocked")).toBeInTheDocument();
  });

  it("should leave the quality open on the web when nothing is shared", () => {
    const options = open();

    expect(options.some((b) => (b as HTMLButtonElement).disabled)).toBe(false);
    expect(screen.queryByText("screenShareQualityLocked")).toBeNull();
  });

  it("should leave the quality open while sharing in the desktop app", () => {
    // Fixture: only its presence is read (isElectron).
    (window as unknown as ElectronWindow).electronAPI = {};
    useVoiceStore.setState({ isStreaming: true });

    const options = open();

    expect(options.some((b) => (b as HTMLButtonElement).disabled)).toBe(false);
  });
});
