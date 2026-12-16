import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useVoiceStore } from "./voiceStore";
import { useP2PCallStore } from "./p2pCallStore";
import { useAuthStore } from "./authStore";
import { registerVoiceLeave } from "./shared/voiceControl";
import { confirmCallEnd } from "./shared/p2pCallControl";
import { useP2PCall } from "../hooks/useP2PCall";
import { handleVoiceEvent } from "../hooks/ws/voiceEventHandlers";
import type { WSHandlerContext } from "../hooks/ws/types";
import type { P2PCall, User } from "../types";
import { INSTANCE_ID } from "../utils/deviceId";

const h = vi.hoisted(() => ({
  callToken: vi.fn(), channelToken: vi.fn(), ws: vi.fn(), leave: vi.fn(), legacy: vi.fn(),
}));
vi.mock("../api/voice", () => ({ getCallToken: h.callToken, getVoiceToken: h.channelToken }));
vi.mock("../api/client", async (actual) => ({
  ...await actual<typeof import("../api/client")>(), ensureFreshToken: async () => true,
}));
vi.mock("../utils/devicePermissions", () => ({ ensureMicPermission: async () => true }));
vi.mock("../call/WebCallEngine", () => ({ WebCallEngine: h.legacy }));
vi.mock("../i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("./uiStore", () => ({
  useUIStore: { getState: () => ({ panels: {}, openTab: vi.fn() }) },
}));

const call: P2PCall = {
  id: "dm", status: "ringing", call_type: "voice", created_at: "",
  caller_id: "me", caller_username: "me", caller_display_name: null, caller_avatar: null,
  receiver_id: "peer", receiver_username: "peer", receiver_display_name: null, receiver_avatar: null,
};
const grant = { success: true, data: { url: "wss://test.invalid", token: "dm-token", e2ee_enabled: false } };
const calls = useP2PCallStore.getState;
const voice = useVoiceStore.getState;

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "me" } as User });
  h.callToken.mockResolvedValue(grant);
  h.channelToken.mockResolvedValue({ success: true, data: { url: "wss://channel.invalid", token: "channel-token" } });
  useVoiceStore.setState({ _wsSend: h.ws });
  useP2PCallStore.setState({ activeCall: call, _sendWS: h.ws });
  registerVoiceLeave(() => {
    if (!voice().currentVoiceChannelId) return;
    h.leave();
    voice().leaveVoiceChannel();
  });
});

afterEach(() => {
  registerVoiceLeave(null);
  calls().cleanup();
  voice().leaveVoiceChannel();
  confirmCallEnd(call.id);
});

async function start() {
  useP2PCallStore.setState({ activeCall: { ...call, status: "active" } });
  await calls().startWebRTC(true);
}

describe("web and Electron DM room", () => {
  it("keeps ringing on channel audio, then leaves before admission and waits for end before rejoining", async () => {
    useVoiceStore.setState({
      currentVoiceChannelId: "old", currentVoiceServerId: "s",
      voiceTarget: { kind: "channel", channelId: "old", serverId: "s" },
      e2eePassphrase: "channel-only", isServerMuted: true, watchingScreenShares: { someone: true },
    });
    const hook = renderHook(useP2PCall);
    calls().handleSignal({ call_id: call.id, type: "offer", sdp: "ignored" });
    expect(h.callToken).not.toHaveBeenCalled();
    expect(voice().currentVoiceChannelId).toBe("old");
    act(() => calls().handleCallAccept({ call_id: call.id }));
    await waitFor(() => expect(voice().livekitToken).toBe("dm-token"));
    expect(h.leave).toHaveBeenCalledBefore(h.callToken);
    expect(h.callToken).toHaveBeenCalledWith(call.id, INSTANCE_ID, expect.any(AbortSignal));
    expect(h.legacy).not.toHaveBeenCalled();
    expect(voice()).toMatchObject({
      voiceTarget: { kind: "call", callId: call.id }, currentVoiceChannelId: null, currentVoiceServerId: null,
      isServerMuted: false, e2eePassphrase: null, watchingScreenShares: {},
    });
    const joining = voice().joinVoiceChannel("next", "s");
    await waitFor(() => expect(h.ws).toHaveBeenCalledWith("p2p_call_end", { call_id: call.id }));
    expect(h.channelToken).not.toHaveBeenCalled();
    calls().handleCallEnd({ call_id: call.id });
    await joining;
    expect(voice().voiceTarget).toEqual({ kind: "channel", channelId: "next", serverId: "s" });
    expect(voice().livekitToken).toBe("channel-token");
    hook.unmount();
  });

  it("resumes without P2P signalling or replacing a working connection", async () => {
    await start();
    h.callToken.mockResolvedValueOnce({ ...grant, data: { ...grant.data, token: "renewed" } });
    calls().resumeCallAfterReconnect();
    await waitFor(() => expect(h.callToken).toHaveBeenCalledTimes(2));
    expect(h.ws.mock.calls).toEqual([["p2p_call_resume", { call_id: call.id }]]);
    expect(voice().livekitToken).toBe("dm-token");
    calls().handleCallEnd({ call_id: call.id });
    expect(voice().voiceTarget).toBeNull();
    expect(voice().livekitToken).toBeNull();
  });

  it("retires a receiver that lost ownership without hanging up its replacement", async () => {
    useAuthStore.setState({ user: { id: "peer" } as User });
    await start();
    calls().handleCallAccept({ call_id: call.id, accepted_by_instance: "other-app" });
    expect(voice().livekitToken).toBeNull();
    expect(calls().activeCall).toBeNull();
    expect(h.ws).not.toHaveBeenCalled();
  });

  it("aborts stale admission and cannot attach after hangup", async () => {
    let resolve!: (result: typeof grant) => void;
    h.callToken.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = start();
    calls().endCall();
    expect(h.callToken.mock.calls[0][2].aborted).toBe(true);
    resolve(grant);
    await pending;
    expect(voice().voiceTarget).toBeNull();
    expect(voice().livekitToken).toBeNull();
  });

  it.each([{ success: false, httpStatus: 403 }, { success: true, data: { ...grant.data, e2ee_enabled: true } }])(
    "fails closed on denied admission or unsupported encryption", async (response) => {
      h.callToken.mockResolvedValueOnce(response);
      await start();
      expect(calls().activeCall).toBeNull();
      expect(voice().voiceTarget).toBeNull();
      expect(h.legacy).not.toHaveBeenCalled();
      expect(h.ws).toHaveBeenCalledWith("p2p_call_end", { call_id: call.id });
    }
  );

  it("keeps channel events out of call moderation and screen subscriptions", async () => {
    await start();
    voice().toggleWatchScreenShare("peer");
    const ctx = { sendVoiceJoin: vi.fn() } as unknown as WSHandlerContext;
    for (const user_id of ["me", "peer"]) {
      await handleVoiceEvent({ op: "voice_state_update", d: {
        user_id, channel_id: "old", action: "update", is_server_muted: true, is_streaming: false,
      } }, ctx);
    }
    voice().handleForceDisconnect();
    voice().pruneWatchesToLiveShares();
    expect(voice().isServerMuted).toBe(false);
    expect(voice().watchingScreenShares).toEqual({ peer: true });
    expect(voice().livekitToken).toBe("dm-token");
    voice().dropWatchScreenShare("peer");
    expect(h.ws).not.toHaveBeenCalled();
  });
});
