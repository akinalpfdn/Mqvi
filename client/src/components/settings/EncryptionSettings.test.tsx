/** Settings > Encryption exists only for a device that holds keys, to look after its old messages. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("../../hooks/useMediaQuery", () => ({
  useIsMobile: () => layout.phone, useIsTouch: () => layout.phone, useMediaQuery: () => false,
}));
vi.mock("../../hooks/useLogout", () => ({ useLogout: () => vi.fn() }));
vi.mock("./VoiceSettings", () => ({ default: () => null }));
vi.mock("../../crypto/keyStorage", async (load) => ({
  ...await load<typeof import("../../crypto/keyStorage")>(), getIdentityKeyPair: vi.fn(async () => null),
}));

import "../../i18n";
import SettingsModal from "./SettingsModal";
import SettingsNav from "./SettingsNav";
import { useAuthStore } from "../../stores/authStore";
import { useE2EEStore, type E2EEInitStatus } from "../../stores/e2eeStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useSettingsBadgeStore } from "../../stores/settingsBadgeStore";
import type { User } from "../../types";

const fetchDevices = vi.fn(async () => {});
const keyless: E2EEInitStatus[] = ["uninitialized", "initializing", "noKeys", "error"];

beforeEach(() => {
  vi.clearAllMocks();
  layout.phone = false;
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useSettingsStore.getState().closeSettings();
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useE2EEStore.setState({ initStatus: "noKeys", localDeviceId: null, devices: [], fetchDevices });
  useSettingsBadgeStore.setState({ refreshAdmin: vi.fn(), refreshMyFeedback: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([{ name: "desktop menu", standalone: false }, { name: "phone menu", standalone: true }])(
  "$name", ({ standalone }) => {
    it.each(keyless)("should leave Encryption out while the device is %s", (initStatus) => {
      useE2EEStore.setState({ initStatus });
      render(<SettingsNav standalone={standalone} />);
      expect(screen.getByText("Security")).toBeInTheDocument();
      expect(screen.queryByText("Encryption")).toBeNull();
    });

    it("should list Encryption for a device that holds keys", () => {
      useE2EEStore.setState({ initStatus: "ready", localDeviceId: "dev1" });
      render(<SettingsNav standalone={standalone} />);
      expect(screen.getByText("Encryption")).toBeInTheDocument();
    });
  },
);

describe("the page itself", () => {
  const openPage = () => {
    render(<SettingsModal />);
    act(() => useSettingsStore.getState().openSettings("encryption"));
  };

  it("should show nothing and ask the server nothing without keys", () => {
    openPage();
    expect(screen.queryByText("Your Devices")).toBeNull();
    expect(fetchDevices).not.toHaveBeenCalled();
  });

  it("should say new messages are not encrypted, and list the devices, with keys", () => {
    useE2EEStore.setState({ initStatus: "ready", localDeviceId: "dev1" });
    openPage();
    expect(screen.getByText(/New messages are not end-to-end encrypted/)).toBeInTheDocument();
    expect(screen.queryByText("Encryption is active")).toBeNull();
    expect(fetchDevices).toHaveBeenCalledOnce();
    // A backup can no longer be restored, so offering to make one would be a false promise.
    expect(screen.queryByText("Recovery Password")).toBeNull();
  });

  it("should close on a phone when the keys are gone", () => {
    layout.phone = true;
    useE2EEStore.setState({ initStatus: "ready", localDeviceId: "dev1" });
    openPage();
    act(() => useE2EEStore.setState({ initStatus: "noKeys", localDeviceId: null }));
    expect(useSettingsStore.getState().isOpen).toBe(false);
  });
});
