import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import "../../i18n";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAuthStore } from "../../stores/authStore";
import { useMicAccessStore } from "../../stores/micAccessStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { P2PCall, dismissIncomingCallUI } from "../../native/callNotifications";
import type { P2PCall as Call, User } from "../../types";
import IncomingCallOverlay from "./IncomingCallOverlay";

const platform = vi.hoisted(() => ({ current: "android" }));
const access = vi.hoisted(() => vi.fn<(options?: object) => Promise<{ status: string; asked_for?: string }>>());
vi.mock("@capacitor/core", async (original) => {
  const core = await original<typeof import("@capacitor/core")>();
  return {
    ...core,
    registerPlugin: (name: string, ...args: unknown[]) =>
      name === "P2PCall" ? { cancelIncomingCall: async () => {}, microphoneAccess: access } : Reflect.apply(core.registerPlugin, core, [name, ...args]),
  };
});

vi.mock("../../utils/constants", async (original) => ({
  ...(await original<typeof import("../../utils/constants")>()),
  getCapacitorPlatform: () => platform.current,
}));

const call: Call = {
  id: "incoming", caller_id: "peer", caller_username: "peer", caller_display_name: null,
  caller_avatar: null, receiver_id: "me", receiver_username: "me", receiver_display_name: null,
  receiver_avatar: null, call_type: "video", status: "ringing", created_at: "2026-12-19T00:00:00Z",
};

beforeEach(() => {
  access.mockReset().mockResolvedValue({ status: "granted" });
  useMicAccessStore.setState({ status: "granted" });
});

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

describe("answering without the microphone permission", () => {
  const original = useP2PCallStore.getState().acceptCall;
  const accept = vi.fn();
  let decide!: (status: string) => Promise<void>;

  /** Pressed, with Android's question on the screen. */
  async function press() {
    useMicAccessStore.setState({ status: null });
    access.mockReset().mockImplementation(async (options) => (options && "request" in options
      ? new Promise((resolve) => { decide = async (status) => { await act(async () => resolve({ status, asked_for: call.id })); }; })
      : { status: "prompt" }));
    const cancel = showInBackground();
    act(() => useAppFocusStore.setState({ isForeground: true }));
    await act(async () => { fireEvent.click(document.querySelector(".ico-btn-accept")!); });
    return cancel;
  }
  beforeEach(() => { accept.mockClear(); useP2PCallStore.setState({ acceptCall: accept }); });
  afterEach(() => useP2PCallStore.setState({ acceptCall: original }));

  it("should ask first, with the camera for a video call, while it goes on ringing", async () => {
    const cancel = await press();
    expect(access).toHaveBeenLastCalledWith({ request: true, call_id: call.id, camera: true });
    expect(accept).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalledWith(expect.objectContaining({ answering: true }));
    await decide("granted");
  });

  it.each(["granted", "prompt", "denied"])("should answer once the user decided: %s", async (status) => {
    const cancel = await press();
    await decide(status);
    expect(cancel).toHaveBeenLastCalledWith({ call_id: call.id, answering: true });
    expect(accept).toHaveBeenCalledExactlyOnceWith(call.id);
  });

  it("should not answer a call that ended, or was answered elsewhere, while the question was open", async () => {
    await press();
    act(() => useP2PCallStore.setState({ incomingCall: null }));
    await decide("granted");
    expect(accept).not.toHaveBeenCalled();
  });

  it("should ask for the next call only after the first question was decided", async () => {
    await press();
    act(() => useP2PCallStore.setState({ incomingCall: { ...call, id: "next" } }));
    await act(async () => { fireEvent.click(document.querySelector(".ico-btn-accept")!); });
    const asked = () => access.mock.calls.flatMap(([options]) => (options && "call_id" in options ? [options.call_id] : []));
    expect(asked()).toEqual([call.id]);
    await decide("prompt");
    expect(asked()).toEqual([call.id, "next"]);
    await decide("granted");
    expect(accept).toHaveBeenCalledExactlyOnceWith("next");
  });

  it("should answer at once in a browser, which asks by itself", async () => {
    platform.current = "web";
    try {
      useMicAccessStore.setState({ status: null });
      showInBackground();
      access.mockClear();
      fireEvent.click(document.querySelector(".ico-btn-accept")!);
      expect(accept).toHaveBeenCalledExactlyOnceWith(call.id);
      expect(access).not.toHaveBeenCalled();
    } finally {
      platform.current = "android";
    }
  });

  it("should not ask for a call that ended while another question was open", async () => {
    await press();
    act(() => useP2PCallStore.setState({ incomingCall: { ...call, id: "next" } }));
    await act(async () => { fireEvent.click(document.querySelector(".ico-btn-accept")!); });
    act(() => useP2PCallStore.setState({ incomingCall: null }));
    await decide("prompt");
    expect(access.mock.calls.filter(([options]) => options)).toHaveLength(1);
    expect(accept).not.toHaveBeenCalled();
  });

  it("should ask once, however often it is pressed", async () => {
    await press();
    await act(async () => { fireEvent.click(document.querySelector(".ico-btn-accept")!); });
    await decide("granted");
    expect(access.mock.calls.filter(([options]) => options)).toHaveLength(1);
    expect(accept).toHaveBeenCalledTimes(1);
  });
});
