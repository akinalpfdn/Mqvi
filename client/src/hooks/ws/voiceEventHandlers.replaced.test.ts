/**
 * voice_replaced: another app of the user took the call over. The app lets its call go — no leave,
 * which would end the other app's — and says where the call went. A notice about a call this app
 * has already moved on from must not end the one it is in now.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const h = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../stores/toastStore", () => ({ useToastStore: { getState: () => ({ addToast: h.addToast }) } }));
vi.mock("../../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const wsSend = vi.fn();

beforeEach(() => {
  h.addToast.mockReset();
  wsSend.mockReset();
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    voiceJoinId: "current",
    afkKickInfo: null,
    currentVoiceServerId: "srv",
    livekitToken: "live",
    wasReplaced: false,
    _wsSend: wsSend,
  });
});

async function replaced(d?: unknown) {
  await handleVoiceEvent({ op: "voice_replaced", d, seq: 1 } as unknown as WSMessage, {} as WSHandlerContext);
}

describe("voice_replaced", () => {
  it("should let the call go and say it moved to another device", async () => {
    await replaced({ channel_id: "vc" });

    const s = useVoiceStore.getState();
    expect(s.currentVoiceChannelId).toBeNull();
    expect(s.wasReplaced).toBe(true);
    expect(h.addToast).toHaveBeenCalledWith("info", "voice:voiceMovedToAnotherDevice", 6000);
  });

  it("should send no leave", async () => {
    await replaced({ channel_id: "vc" });

    expect(wsSend.mock.calls.filter(([op]) => op === "voice_leave")).toEqual([]);
  });

  it("should leave a call this app has moved on to alone", async () => {
    await replaced({ channel_id: "earlier" });

    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc");
    expect(useVoiceStore.getState().wasReplaced).toBe(false);
    expect(h.addToast).not.toHaveBeenCalled();
  });

  it("should do nothing when this app is not in a call", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null });

    await replaced({ channel_id: "vc" });

    expect(useVoiceStore.getState().wasReplaced).toBe(false);
    expect(h.addToast).not.toHaveBeenCalled();
  });
});

describe("scoped voice exits", () => {
  it.each(["voice_replaced", "voice_afk_kick", "voice_force_disconnect"])(
    "ignores %s for an earlier call in this channel",
    async (op) => {
      const d = { channel_id: "vc", join_id: "old", channel_name: "Lobby", server_name: "Community" };
      await handleVoiceEvent({ op, d, seq: 1 } as WSMessage, {} as WSHandlerContext);
      expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc");
      expect(useVoiceStore.getState().afkKickInfo).toBeNull();
      expect(h.addToast).not.toHaveBeenCalled();
    },
  );

  it("shows the AFK notice once for the current call", async () => {
    const d = { channel_id: "vc", join_id: "current", channel_name: "Lobby", server_name: "Community" };
    const msg = { op: "voice_afk_kick", d, seq: 1 } as WSMessage;
    await handleVoiceEvent(msg, {} as WSHandlerContext);
    const voice = useVoiceStore.getState();
    expect(voice.currentVoiceChannelId).toBeNull();
    expect(voice.afkKickInfo).toEqual({ channelName: "Lobby", serverName: "Community" });
    voice.dismissAFKKick();
    await handleVoiceEvent(msg, {} as WSHandlerContext);
    expect(useVoiceStore.getState().afkKickInfo).toBeNull();
  });
});
