import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAppUpdateStore } from "../../stores/appUpdateStore";
import { useMicAccessStore } from "../../stores/micAccessStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { handleBack } from "../../utils/backStack";
import type { P2PCall } from "../../types";
import { CallAccessPrompt } from "./CallAccessPrompt";
import { CallAccessSetting } from "./CallAccessSetting";

const access = vi.hoisted(() => ({ ios: false, microphoneAccess: vi.fn(), openMicrophoneSettings: vi.fn(), fullScreenAccess: vi.fn(), openFullScreenSettings: vi.fn() }));
vi.mock("../../native/callNotifications", () => ({ P2PCall: access }));
vi.mock("../../utils/constants", async (load) => ({
  ...await load<typeof import("../../utils/constants")>(),
  getCapacitorPlatform: () => access.ios ? "ios" : "android",
}));
const denied = { supported: true, allowed: false };

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  access.ios = false;
  access.fullScreenAccess.mockResolvedValue(denied);
  access.openFullScreenSettings.mockResolvedValue(undefined);
  useAppFocusStore.setState({ isForeground: true });
  useMicAccessStore.setState({ status: null });
});

afterEach(() => {
  cleanup();
  useAppUpdateStore.setState({ promptVisible: false });
  useP2PCallStore.setState({ incomingCall: null });
  localStorage.clear();
});

describe("full-screen call permission", () => {
  it.each(["Not now", "Back", "Allow"])("remembers %s across sign-ins", async (choice) => {
    const first = render(<CallAccessPrompt />);
    await screen.findByRole("dialog");
    if (choice === "Back") act(() => { expect(handleBack()).toBe(true); });
    else fireEvent.click(screen.getByRole("button", { name: choice }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(access.openFullScreenSettings).toHaveBeenCalledTimes(choice === "Allow" ? 1 : 0);
    first.unmount();
    render(<CallAccessPrompt />);
    expect(access.fullScreenAccess).toHaveBeenCalledTimes(1);
  });

  it("dismisses with a downward swipe without opening Android settings", async () => {
    render(<CallAccessPrompt />);
    const sheet = await screen.findByRole("dialog");
    fireEvent.touchStart(sheet, { touches: [{ clientX: 80, clientY: 20 }] });
    fireEvent.touchMove(sheet, { touches: [{ clientX: 80, clientY: 178 }] });
    fireEvent.touchEnd(sheet);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(access.openFullScreenSettings).not.toHaveBeenCalled();
  });

  it.each([{ supported: false, allowed: false }, { supported: true, allowed: true }])(
    "skips the prompt for %o", async (result) => {
      access.fullScreenAccess.mockResolvedValue(result);
      await act(async () => { render(<CallAccessPrompt />); });
      expect(access.fullScreenAccess).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("keeps an interrupted prompt pending until the user can respond", async () => {
    useAppUpdateStore.setState({ promptVisible: true });
    render(<CallAccessPrompt />);
    expect(access.fullScreenAccess).not.toHaveBeenCalled();
    act(() => useAppUpdateStore.setState({ promptVisible: false }));
    await screen.findByRole("dialog");
    act(() => useP2PCallStore.setState({ incomingCall: { id: "call" } as P2PCall }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(handleBack()).toBe(false);
    act(() => useP2PCallStore.setState({ incomingCall: null }));
    await screen.findByRole("dialog");
  });

  it("reads the actual grant on resume after opening settings manually", async () => {
    const first = render(<CallAccessPrompt />);
    fireEvent.click(await screen.findByText("Not now"));
    first.unmount();
    render(<CallAccessSetting />);
    fireEvent.click(await screen.findByText("Open Android settings"));
    expect(access.openFullScreenSettings).toHaveBeenCalledOnce();
    expect(screen.getByText(/^Off ·/)).toBeInTheDocument();
    act(() => useAppFocusStore.setState({ isForeground: false }));
    access.fullScreenAccess.mockResolvedValue({ supported: true, allowed: true });
    act(() => useAppFocusStore.setState({ isForeground: true }));
    await screen.findByText(/^On ·/);
  });

  it("explains the manual path if Android cannot open the setting", async () => {
    access.openFullScreenSettings.mockRejectedValue(new Error("unavailable"));
    render(<CallAccessPrompt />);
    fireEvent.click(await screen.findByText("Allow"));
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toContain("Full-screen alerts"));
  });
});

describe("the microphone on iOS", () => {
  beforeEach(() => { access.ios = true; });

  it("should not ask at the first start", async () => {
    access.microphoneAccess.mockResolvedValue({ status: "prompt" });
    await act(async () => { render(<><CallAccessPrompt /><CallAccessSetting /></>); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(access.microphoneAccess).not.toHaveBeenCalledWith(expect.objectContaining({ request: true }));
    expect(access.fullScreenAccess).not.toHaveBeenCalled();
  });

  it("should lead to the settings once it was refused, and recheck when returning", async () => {
    access.microphoneAccess.mockResolvedValue({ status: "denied" });
    render(<CallAccessSetting />);
    fireEvent.click(await screen.findByText("Open Settings"));
    expect(access.openMicrophoneSettings).toHaveBeenCalledOnce();
    act(() => useAppFocusStore.setState({ isForeground: false }));
    access.microphoneAccess.mockResolvedValue({ status: "granted" });
    await act(async () => useAppFocusStore.setState({ isForeground: true }));
    expect(screen.queryByText("Open Settings")).toBeNull();
  });
});
