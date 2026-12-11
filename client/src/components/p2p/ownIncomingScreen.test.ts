/**
 * An iOS app answered from its own incoming-call screen while CallKit rang the same call raced CallKit,
 * and the call's audio session could not be activated (measured 2026-12-11). A call CallKit rings on this
 * device is answered through CallKit alone; every other case keeps the app's screen.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/deviceId", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/deviceId")>()),
  getDeviceId: () => "this-device",
}));

import { showsOwnIncomingScreen } from "./ownIncomingScreen";
import { useP2PCallStore } from "../../stores/p2pCallStore";

const base = { isIOS: true, callId: "call-1", systemRingingCallId: null, ringDecision: null, waitedOut: false };

describe("the app's own incoming-call screen", () => {
  it("should always show on Android and desktop", () => {
    expect(showsOwnIncomingScreen({ ...base, isIOS: false, systemRingingCallId: "call-1" })).toBe(true);
  });

  it("should stay hidden on iOS while CallKit rings the call", () => {
    expect(showsOwnIncomingScreen({ ...base, systemRingingCallId: "call-1" })).toBe(false);
  });

  it("should stay hidden on iOS when the server says CallKit rings this device", () => {
    expect(showsOwnIncomingScreen({ ...base, ringDecision: { callId: "call-1", callKitHere: true }, waitedOut: true })).toBe(false);
  });

  // Do-not-disturb, invisible or no VoIP token: no CallKit, so the app's screen is the only way to answer.
  it("should show on iOS at once when the server says CallKit does not ring this device", () => {
    expect(showsOwnIncomingScreen({ ...base, ringDecision: { callId: "call-1", callKitHere: false } })).toBe(true);
  });

  it("should wait on iOS for the server's word, and show once the wait is over", () => {
    expect(showsOwnIncomingScreen(base)).toBe(false);
    expect(showsOwnIncomingScreen({ ...base, waitedOut: true })).toBe(true);
  });

  it("should not take another call's word", () => {
    expect(showsOwnIncomingScreen({ ...base, ringDecision: { callId: "call-0", callKitHere: false } })).toBe(false);
  });
});

describe("the server's word on a ring", () => {
  it("should say CallKit rings here when this device is named", () => {
    useP2PCallStore.getState().handleCallRung({ call_id: "call-1", callkit_device_ids: ["other", "this-device"] });

    expect(useP2PCallStore.getState().ringDecision).toEqual({ callId: "call-1", callKitHere: true });
  });

  it("should say CallKit does not ring here when this device is not named, or none is", () => {
    useP2PCallStore.getState().handleCallRung({ call_id: "call-2", callkit_device_ids: ["other"] });
    expect(useP2PCallStore.getState().ringDecision).toEqual({ callId: "call-2", callKitHere: false });

    useP2PCallStore.getState().handleCallRung({ call_id: "call-3", callkit_device_ids: null });
    expect(useP2PCallStore.getState().ringDecision).toEqual({ callId: "call-3", callKitHere: false });
  });
});
