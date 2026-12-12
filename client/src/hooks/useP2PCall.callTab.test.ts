/**
 * The receiver's call tab opened while the call rang and showed the caller's "<name> calling…" screen;
 * the incoming-call overlay hid it until iOS stopped showing that overlay for calls CallKit rings.
 */
import { describe, it, expect } from "vitest";
import { callTabOpens } from "./useP2PCall";

describe("the call's tab", () => {
  it("should open for the caller while it rings", () => {
    expect(callTabOpens({ caller_id: "me", status: "ringing" }, "me")).toBe(true);
  });

  it("should wait for the receiver to answer", () => {
    expect(callTabOpens({ caller_id: "them", status: "ringing" }, "me")).toBe(false);
    expect(callTabOpens({ caller_id: "them", status: "active" }, "me")).toBe(true);
  });
});
