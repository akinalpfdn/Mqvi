import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import "../../i18n";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { P2PCall, dismissIncomingCallUI } from "../../native/callNotifications";
import type { P2PCall as Call, User } from "../../types";
import IncomingCallOverlay from "./IncomingCallOverlay";

vi.mock("@capacitor/core", async (original) => {
  const core = await original<typeof import("@capacitor/core")>();
  return {
    ...core,
    registerPlugin: (name: string, ...args: unknown[]) =>
      name === "P2PCall" ? { cancelIncomingCall: async () => {} } : Reflect.apply(core.registerPlugin, core, [name, ...args]),
  };
});

vi.mock("../../utils/constants", async (original) => ({
  ...(await original<typeof import("../../utils/constants")>()),
  getCapacitorPlatform: () => "android",
}));

const call: Call = {
  id: "incoming", caller_id: "peer", caller_username: "peer", caller_display_name: null,
  caller_avatar: null, receiver_id: "me", receiver_username: "me", receiver_display_name: null,
  receiver_avatar: null, call_type: "video", status: "ringing", created_at: "2026-12-19T00:00:00Z",
};

function showInBackground() {
  const cancel = vi.spyOn(P2PCall, "cancelIncomingCall").mockResolvedValue(undefined);
  useAuthStore.setState({ user: { id: "me" } as User });
  useP2PCallStore.setState({ incomingCall: call });
  useAppFocusStore.setState({ isForeground: false });
  render(<IncomingCallOverlay />);
  return cancel;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useP2PCallStore.setState({ incomingCall: null });
  useAuthStore.setState({ user: null });
  useAppFocusStore.setState({ isForeground: null });
});

describe("Android lock screen ring", () => {
  it.each(["accept", "decline"] as const)("marks the local %s before sending the socket action", (action) => {
    const original = useP2PCallStore.getState()[`${action}Call`];
    const decide = vi.fn();
    useP2PCallStore.setState({ [`${action}Call`]: decide });
    try {
      const cancel = showInBackground();
      act(() => useAppFocusStore.setState({ isForeground: true }));
      fireEvent.click(document.querySelector(`.ico-btn-${action}`)!);
      expect(cancel).toHaveBeenLastCalledWith({ call_id: call.id, answering: action === "accept" });
      expect(decide).toHaveBeenCalledWith(call.id);
      expect(cancel.mock.invocationCallOrder.at(-1)).toBeLessThan(decide.mock.invocationCallOrder[0]);
    } finally {
      useP2PCallStore.setState({ [`${action}Call`]: original });
    }
  });

  it("hands off just once when the page reaches the foreground", () => {
    const cancel = showInBackground();
    expect(cancel).not.toHaveBeenCalled();
    act(() => useAppFocusStore.setState({ isForeground: true }));
    act(() => useAppFocusStore.setState({ isForeground: false }));
    act(() => useAppFocusStore.setState({ isForeground: true }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({ call_id: call.id, overlay: true });
  });

  it("dismisses the ended call while hidden without handing it off on resume", () => {
    const cancel = showInBackground();
    dismissIncomingCallUI(call.id, "answeredElsewhere");
    act(() => useP2PCallStore.setState({ incomingCall: null }));
    act(() => useAppFocusStore.setState({ isForeground: true }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({ call_id: call.id });
  });
});
