/**
 * The client's server mute / deafen follows the server's record of this session. Only an admin's
 * "update" used to reach it, so a session the server resumed or a change made while the websocket
 * was down left the client hearing a room it was deafened in (deafen is enforced only here).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));
vi.mock("../../api/voice", () => ({
  getVoiceToken: vi.fn(async (_serverId: string, channelId: string) => ({
    success: true,
    data: { token: "tok", url: "wss://lk", channel_id: channelId },
  })),
}));
vi.mock("../../api/client", async () => ({
  ...(await vi.importActual<typeof import("../../api/client")>("../../api/client")),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  ensureMicPermission: vi.fn(async () => true),
}));
vi.mock("../../stores/shared/voiceRecovery", async () => ({
  ...(await vi.importActual<typeof import("../../stores/shared/voiceRecovery")>("../../stores/shared/voiceRecovery")),
  isVoiceRecoveryAllowed: () => true,
}));

import { handleVoiceEvent } from "./voiceEventHandlers";
import { VOICE_RECOVERY_KEY } from "../../stores/shared/voiceRecovery";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useServerStore } from "../../stores/serverStore";
import { useVoiceModerationStore } from "../../stores/voiceModerationStore";
import type { User, WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const ME = "me";

const entry = (channel_id: string, serverMuted: boolean, serverDeafened: boolean) => ({
  user_id: ME, channel_id, server_id: "s1", username: ME, display_name: ME, avatar_url: "",
  is_muted: false, is_deafened: false, is_streaming: false,
  is_server_muted: serverMuted, is_server_deafened: serverDeafened,
});

const ctx = { sendVoiceJoin: vi.fn() } as unknown as WSHandlerContext;

function event(op: string, d: unknown): WSMessage {
  return { op, d, seq: 1 } as unknown as WSMessage;
}

function serverFlags() {
  const { isServerMuted, isServerDeafened } = useVoiceStore.getState();
  return { isServerMuted, isServerDeafened };
}

beforeEach(() => {
  // Fixture: the handlers read only the id.
  useAuthStore.setState({ user: { id: ME } as unknown as User });
  useServerStore.setState({ activeServerId: "s1" });
  useVoiceStore.setState({
    currentVoiceChannelId: "c1",
    currentVoiceServerId: "s1",
    voiceStates: {},
    isServerMuted: false,
    isServerDeafened: false,
  });
  useVoiceModerationStore.setState({ byServer: {} });
});

describe("own server mute and deafen", () => {
  it("should take them from the server's join of this session", async () => {
    useVoiceStore.setState({ isServerMuted: true, isServerDeafened: true });

    await handleVoiceEvent(event("voice_state_update", { ...entry("c1", false, false), action: "join" }), ctx);

    expect(serverFlags()).toEqual({ isServerMuted: false, isServerDeafened: false });
  });

  it("should not take them from a join in a channel this client is not in", async () => {
    await handleVoiceEvent(event("voice_state_update", { ...entry("c2", true, true), action: "join" }), ctx);

    expect(serverFlags()).toEqual({ isServerMuted: false, isServerDeafened: false });
  });

  it("should take a change missed while the websocket was down from the resync", async () => {
    await handleVoiceEvent(event("voice_states_sync", { states: [entry("c1", true, true)] }), ctx);

    expect(serverFlags()).toEqual({ isServerMuted: true, isServerDeafened: true });
  });

  it("should keep them for a session resumed after a reload", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null });

    await handleVoiceEvent(event("voice_states_sync", { states: [entry("c1", true, true)] }), ctx);
    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("c1"));

    expect(serverFlags()).toEqual({ isServerMuted: true, isServerDeafened: true });
  });

  // A reload is a new app: its recovery takes the call over from the page it replaced.
  it("should resume a session after a reload with a join", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null });
    vi.mocked(ctx.sendVoiceJoin).mockClear();

    await handleVoiceEvent(event("voice_states_sync", { states: [entry("c1", false, false)] }), ctx);

    await vi.waitFor(() => expect(ctx.sendVoiceJoin).toHaveBeenCalledWith("c1", "join"));
  });

  // The call this tab was in, by its join id: the server hands it over only if it is still that call,
  // not one another device took while the tab slept.
  it("should resume the call under the join id the tab's mark names", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null, voiceJoinId: null });
    sessionStorage.setItem(VOICE_RECOVERY_KEY, JSON.stringify({ channelId: "c1", joinId: "j-old" }));
    vi.mocked(ctx.sendVoiceJoin).mockClear();

    await handleVoiceEvent(event("voice_states_sync", { states: [entry("c1", false, false)] }), ctx);

    await vi.waitFor(() => expect(ctx.sendVoiceJoin).toHaveBeenCalledWith("c1", "join"));
    expect(useVoiceStore.getState().voiceJoinId).toBe("j-old");
    sessionStorage.removeItem(VOICE_RECOVERY_KEY);
  });

  // The server keeps them per server until a moderator lifts them: a new call there starts with them
  // rather than unmuted until the server's join event arrives.
  it("should start a new call with the flags the server keeps for that server", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null });
    useVoiceModerationStore.setState({ byServer: { s1: { [ME]: { server_muted: true, server_deafened: true } } } });

    await useVoiceStore.getState().joinVoiceChannel("c1", "s1");

    expect(serverFlags()).toEqual({ isServerMuted: true, isServerDeafened: true });
  });

  it("should leave them to the server's join while that server's list has not arrived", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null });

    await useVoiceStore.getState().joinVoiceChannel("c1", "s1");

    expect(serverFlags()).toEqual({ isServerMuted: false, isServerDeafened: false });
  });

  // A resumed call holds the server's own flags for it (voice_states_sync); a list fetched earlier must
  // not overwrite them.
  it("should keep a resumed call's flags over the list", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null });
    useVoiceModerationStore.setState({ byServer: { s1: {} } });

    await handleVoiceEvent(event("voice_states_sync", { states: [entry("c1", true, true)] }), ctx);
    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("c1"));

    expect(serverFlags()).toEqual({ isServerMuted: true, isServerDeafened: true });
  });
});
