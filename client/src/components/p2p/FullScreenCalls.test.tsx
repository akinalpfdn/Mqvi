import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAppUpdateStore } from "../../stores/appUpdateStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { handleBack } from "../../utils/backStack";
import type { P2PCall } from "../../types";
import { FullScreenCallPrompt, FullScreenCallSetting } from "./FullScreenCalls";

const access = vi.hoisted(() => ({ fullScreenAccess: vi.fn(), openFullScreenSettings: vi.fn() }));
vi.mock("../../native/callNotifications", () => ({ P2PCall: access }));
const denied = { supported: true, allowed: false };

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  access.fullScreenAccess.mockResolvedValue(denied);
  access.openFullScreenSettings.mockResolvedValue(undefined);
  useAppFocusStore.setState({ isForeground: true });
});

afterEach(() => {
  cleanup();
  useAppUpdateStore.setState({ promptVisible: false });
  useP2PCallStore.setState({ incomingCall: null });
  localStorage.clear();
});

describe("full-screen call permission", () => {
  it.each(["Not now", "Back", "Allow"])("remembers %s across sign-ins", async (choice) => {
    const first = render(<FullScreenCallPrompt />);
    await screen.findByRole("dialog");
    if (choice === "Back") act(() => { expect(handleBack()).toBe(true); });
    else fireEvent.click(screen.getByRole("button", { name: choice }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(access.openFullScreenSettings).toHaveBeenCalledTimes(choice === "Allow" ? 1 : 0);
    first.unmount();
    render(<FullScreenCallPrompt />);
    expect(access.fullScreenAccess).toHaveBeenCalledTimes(1);
  });

  it("dismisses with a downward swipe without opening Android settings", async () => {
    render(<FullScreenCallPrompt />);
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
      await act(async () => { render(<FullScreenCallPrompt />); });
      expect(access.fullScreenAccess).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("keeps an interrupted prompt pending until the user can respond", async () => {
    useAppUpdateStore.setState({ promptVisible: true });
    render(<FullScreenCallPrompt />);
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
    const first = render(<FullScreenCallPrompt />);
    fireEvent.click(await screen.findByText("Not now"));
    first.unmount();
    render(<FullScreenCallSetting />);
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
    render(<FullScreenCallPrompt />);
    fireEvent.click(await screen.findByText("Allow"));
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toContain("Full-screen alerts"));
  });
});
