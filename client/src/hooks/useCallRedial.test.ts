import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCallRedial } from "./useCallRedial";
import { useAppFocusStore } from "../stores/appFocusStore";
import { useAuthStore } from "../stores/authStore";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useVoiceStore } from "../stores/voiceStore";
import type { P2PCallPlugin } from "../native/callNotifications";

const { takeRedial, addListener, remove, platform } = vi.hoisted(() => ({
  platform: { current: "ios" },
  takeRedial: vi.fn<P2PCallPlugin["takeRedial"]>(),
  addListener: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("../native/callNotifications", async (load) => ({
  ...(await load<typeof import("../native/callNotifications")>()),
  P2PCall: { addListener, takeRedial },
}));
vi.mock("../utils/constants", async (load) => ({
  ...(await load<typeof import("../utils/constants")>()),
  getCapacitorPlatform: () => platform.current,
  SERVER_URL: "https://test.mqvi.net",
}));

const send = vi.fn();
const ready = { status: "ready", peer: "other", video: true } as const;
beforeEach(() => {
  vi.clearAllMocks();
  addListener.mockResolvedValue({ remove });
  takeRedial.mockReset().mockResolvedValue({});
  useAuthStore.setState({ isSessionConfirmed: true, user: { id: "me" } as never });
  useAppFocusStore.setState({ isForeground: true });
  useVoiceStore.setState({ currentVoiceChannelId: null });
  useP2PCallStore.setState({ _sendWS: send, activeCall: null, incomingCall: null, systemRingingCallId: null });
});

describe.each(["ios", "android"])("%s callback", (os) => {
  beforeEach(() => { platform.current = os; });
  it("waits for login, foreground and socket before consuming the cold launch once", async () => {
    useAuthStore.setState({ isSessionConfirmed: false });
    useAppFocusStore.setState({ isForeground: false });
    takeRedial.mockResolvedValueOnce(ready);
    const { rerender, unmount } = renderHook((connected) => useCallRedial(connected), { initialProps: false });
    rerender(true);
    act(() => useAuthStore.setState({ isSessionConfirmed: true }));
    expect(addListener).not.toHaveBeenCalled();
    rerender(false);
    act(() => useAppFocusStore.setState({ isForeground: true }));
    expect(addListener).not.toHaveBeenCalled();
    rerender(true);
    await waitFor(() => expect(send).toHaveBeenCalledWith("p2p_call_initiate", { receiver_id: "other", call_type: "video" }));
    expect(takeRedial).toHaveBeenCalledWith({ account: "me", server: "https://test.mqvi.net" });
    rerender(false);
    rerender(true);
    await waitFor(() => expect(takeRedial).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenCalledTimes(1);
    unmount();
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
  });

  it("takes an audio callback while running", async () => {
    renderHook(() => useCallRedial(true));
    await waitFor(() => expect(takeRedial).toHaveBeenCalledTimes(1));
    expect(addListener).toHaveBeenCalledWith("redial", expect.any(Function));
    takeRedial.mockResolvedValueOnce({ ...ready, video: false });
    await act(async () => addListener.mock.calls[0][1]());
    expect(send).toHaveBeenCalledWith("p2p_call_initiate", { receiver_id: "other", call_type: "voice" });
  });

  it("drops a result delivered after sign-out", async () => {
    let release!: () => void;
    takeRedial.mockReturnValueOnce(new Promise((resolve) => { release = () => resolve(ready); }));
    renderHook(() => useCallRedial(true));
    await waitFor(() => expect(takeRedial).toHaveBeenCalled());
    act(() => useAuthStore.setState({ isSessionConfirmed: false }));
    await act(async () => release());
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["microphone", "unavailable", "ringing", "channel", "self"])("does not dial for %s", async (why) => {
    if (why === "ringing") useP2PCallStore.setState({ systemRingingCallId: "ring" });
    if (why === "channel") useVoiceStore.setState({ currentVoiceChannelId: "channel" });
    takeRedial.mockResolvedValueOnce(why === "microphone" || why === "unavailable"
      ? { status: why } : { ...ready, peer: why === "self" ? "me" : "other" });
    await act(async () => { renderHook(() => useCallRedial(true)); });
    expect(takeRedial).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
