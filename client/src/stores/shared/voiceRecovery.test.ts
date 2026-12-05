/** The reload mark names the call by its join id; a mark written before join ids still recovers. */
import { describe, it, expect, beforeEach } from "vitest";
import { VOICE_RECOVERY_KEY, markVoiceActive, isVoiceRecoveryAllowed, voiceRecoveryJoinId, clearVoiceRecoveryMark } from "./voiceRecovery";

beforeEach(() => clearVoiceRecoveryMark());

describe("the voice recovery mark", () => {
  it("should name the channel and the call's join id", () => {
    markVoiceActive("vc", "j1");

    expect(isVoiceRecoveryAllowed("vc")).toBe(true);
    expect(isVoiceRecoveryAllowed("other")).toBe(false);
    expect(voiceRecoveryJoinId()).toBe("j1");
  });

  it("should still read a mark from before join ids, which names no call", () => {
    sessionStorage.setItem(VOICE_RECOVERY_KEY, "vc");

    expect(isVoiceRecoveryAllowed("vc")).toBe(true);
    expect(voiceRecoveryJoinId()).toBeNull();
  });

  it("should allow nothing once cleared", () => {
    markVoiceActive("vc", "j1");
    clearVoiceRecoveryMark();

    expect(isVoiceRecoveryAllowed("vc")).toBe(false);
    expect(voiceRecoveryJoinId()).toBeNull();
  });
});
