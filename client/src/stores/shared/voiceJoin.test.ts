/**
 * One sender for voice_join. Two had drifted apart: only one dropped a leave still waiting, and a path
 * sending without the call's join id makes the server read its re-assert as a lost join.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const outbox = vi.hoisted(() => ({ forgetVoiceLeave: vi.fn() }));
vi.mock("./voiceLeaveOutbox", () => outbox);

import { sendVoiceJoin, sendVoiceSwitchLeave } from "./voiceJoin";
import { useVoiceStore } from "../voiceStore";

const send = vi.fn();

beforeEach(() => {
  send.mockReset();
  outbox.forgetVoiceLeave.mockReset();
  useVoiceStore.setState({ isMuted: true, isDeafened: false, voiceJoinId: "j1" });
});

describe("sendVoiceJoin", () => {
  it("should name the call's join, mute and deafen, and drop a leave still waiting", () => {
    sendVoiceJoin(send, "vc", "reassert");

    expect(send).toHaveBeenCalledWith("voice_join", {
      channel_id: "vc", is_muted: true, is_deafened: false, intent: "reassert", join_id: "j1",
    });
    expect(outbox.forgetVoiceLeave).toHaveBeenCalledTimes(1);
  });

  it("should drop a leave still waiting even with no socket to send on", () => {
    sendVoiceJoin(null, "vc", "join");

    expect(outbox.forgetVoiceLeave).toHaveBeenCalledTimes(1);
  });
});

describe("sendVoiceSwitchLeave", () => {
  it("should name the call it leaves", () => {
    sendVoiceSwitchLeave(send, "old", "channel_switch");

    expect(send).toHaveBeenCalledWith("voice_leave", { channel_id: "old", reason: "channel_switch", join_id: "j1" });
  });

  it("should name the call it is told to, once the store holds the next one", () => {
    sendVoiceSwitchLeave(send, "old", "switch_fallback", "j0");

    expect(send).toHaveBeenCalledWith("voice_leave", { channel_id: "old", reason: "switch_fallback", join_id: "j0" });
  });
});

// Loaded as raw text through Vite (see i18n/parity.test.ts).
const SOURCES = import.meta.glob(["../../**/*.ts", "../../**/*.tsx", "!../../**/*.test.ts", "!../../**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("the voice_join senders", () => {
  it("should be this module alone", () => {
    expect(Object.keys(SOURCES)).toContain("../../hooks/useWebSocket.ts"); // the glob reaches the senders

    const senders = Object.entries(SOURCES)
      .filter(([file, raw]) => file !== "./voiceJoin.ts" && /["']voice_join["']/.test(raw))
      .map(([file]) => file);

    expect(senders).toEqual([]);
  });
});
