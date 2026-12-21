import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useVoiceStore } from "./voiceStore";
import * as voiceApi from "../api/voice";
import type { VoiceTokenResponse } from "../types";

// Mock external dependencies that voiceStore imports at module level
vi.mock("../api/voice", () => ({ getVoiceToken: vi.fn() }));
vi.mock("../api/client", async () => ({
  ensureFreshToken: vi.fn(),
  isTransientStatus: (await vi.importActual<typeof import("../api/client")>("../api/client")).isTransientStatus,
}));
vi.mock("../utils/sounds", () => ({
  playJoinSound: vi.fn(),
  playLeaveSound: vi.fn(),
  playMuteOnSound: vi.fn(),
  playMuteOffSound: vi.fn(),
  playDeafenOnSound: vi.fn(),
  playDeafenOffSound: vi.fn(),
  closeAudioContext: vi.fn(),
}));
vi.mock("./preferencesStore", () => ({
  usePreferencesStore: { getState: () => ({ set: vi.fn() }) },
}));
vi.mock("./serverStore", () => ({
  useServerStore: { getState: () => ({ activeServerId: "srv1" }) },
}));

function resetStore() {
  useVoiceStore.setState({
    voiceStates: {},
    currentVoiceChannelId: null,
    voiceJoinId: null,
    voiceJoinAcked: false,
    serverVoiceOwnership: false,
    inputMode: "voice_activity",
    isMuted: false,
    isDeafened: false,
    isStreaming: false,
    livekitUrl: null,
    livekitToken: null,
    e2eePassphrase: null,
    activeSpeakers: {},
    watchingScreenShares: {},
    screenShareViewers: {},
    preMuteVolumes: {},
    rtt: 0,
    wasReplaced: false,
    voiceReconnectingSince: null,
    _onLeaveCallback: null,
    _wsSend: null,
  });
}

describe("voiceStore", () => {
  beforeEach(() => {
    resetStore();
  });

  // ─── Mute / Deafen Toggle Logic ───

  describe("toggleMute", () => {
    it("should toggle mute on", () => {
      useVoiceStore.getState().toggleMute();
      expect(useVoiceStore.getState().isMuted).toBe(true);
    });

    it("should toggle mute off", () => {
      useVoiceStore.setState({ isMuted: true });
      useVoiceStore.getState().toggleMute();
      expect(useVoiceStore.getState().isMuted).toBe(false);
    });

    it("should disable deafen when toggling mute while deafened", () => {
      useVoiceStore.setState({ isMuted: true, isDeafened: true });
      useVoiceStore.getState().toggleMute();
      const state = useVoiceStore.getState();
      expect(state.isMuted).toBe(false);
      expect(state.isDeafened).toBe(false);
    });
  });

  describe("toggleDeafen", () => {
    it("should enable deafen and mute together", () => {
      useVoiceStore.getState().toggleDeafen();
      const state = useVoiceStore.getState();
      expect(state.isDeafened).toBe(true);
      expect(state.isMuted).toBe(true);
    });

    it("should disable deafen and unmute together", () => {
      useVoiceStore.setState({ isDeafened: true, isMuted: true });
      useVoiceStore.getState().toggleDeafen();
      const state = useVoiceStore.getState();
      expect(state.isDeafened).toBe(false);
      expect(state.isMuted).toBe(false);
    });
  });

  // ─── Voice State WS Handlers ───

  describe("handleVoiceStateUpdate", () => {
    const baseUpdate = {
      user_id: "u1",
      channel_id: "ch1",
      username: "alice",
      display_name: "Alice",
      avatar_url: "",
      is_muted: false,
      is_deafened: false,
      is_streaming: false,
      is_server_muted: false,
      is_server_deafened: false,
    };

    it("should add user on join", () => {
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
      });
      const states = useVoiceStore.getState().voiceStates;
      expect(states["ch1"]).toHaveLength(1);
      expect(states["ch1"][0].user_id).toBe("u1");
    });

    it("should remove user from previous channel on join", () => {
      // User is in ch1
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
        channel_id: "ch1",
      });
      // User moves to ch2
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
        channel_id: "ch2",
      });
      const states = useVoiceStore.getState().voiceStates;
      expect(states["ch1"]).toBeUndefined(); // removed, was empty
      expect(states["ch2"]).toHaveLength(1);
    });

    it("should remove user on leave", () => {
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
      });
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "leave",
      });
      const states = useVoiceStore.getState().voiceStates;
      expect(states["ch1"]).toBeUndefined();
    });

    it("should update mute/deafen/stream state", () => {
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
      });
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "update",
        is_muted: true,
        is_streaming: true,
      });
      const user = useVoiceStore.getState().voiceStates["ch1"][0];
      expect(user.is_muted).toBe(true);
      expect(user.is_streaming).toBe(true);
    });

    it("should clean up empty channel entries on leave", () => {
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "join",
      });
      useVoiceStore.getState().handleVoiceStateUpdate({
        ...baseUpdate,
        action: "leave",
      });
      expect(useVoiceStore.getState().voiceStates).toEqual({});
    });
  });

  describe("applyVoiceToken", () => {
    type TokenAnswer = Awaited<ReturnType<typeof voiceApi.getVoiceToken>>;
    const token: VoiceTokenResponse = { token: "t", url: "wss://lk", channel_id: "vc" };

    it("binds a recovery request to the acknowledged call", async () => {
      useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv1",
        voiceJoinId: "join", voiceJoinAcked: true, serverVoiceOwnership: true });
      vi.mocked(voiceApi.getVoiceToken).mockResolvedValueOnce({ success: true, data: token } as TokenAnswer);
      const { signal } = new AbortController();
      await useVoiceStore.getState().fetchVoiceToken("vc", undefined, signal);
      expect(voiceApi.getVoiceToken).toHaveBeenCalledWith("srv1", "vc", signal, {
        instance_id: expect.any(String), join_id: "join",
      });
    });

    it("does not request the next call's credentials after an auth refresh", async () => {
      useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv1",
        voiceJoinId: "old", voiceJoinAcked: true, serverVoiceOwnership: true });
      vi.mocked(voiceApi.getVoiceToken).mockClear();
      const pending = useVoiceStore.getState().fetchVoiceToken("vc", undefined, new AbortController().signal);
      useVoiceStore.setState({ voiceJoinId: "new" });
      await pending;
      expect(voiceApi.getVoiceToken).not.toHaveBeenCalled();
    });

    // A force disconnect handled while the token request is in flight must not be undone by the
    // response: the room connects whenever a token is present.
    it("should not write a token for a channel the user left meanwhile", async () => {
      let answer: (v: TokenAnswer) => void = () => {};
      vi.mocked(voiceApi.getVoiceToken).mockReturnValueOnce(
        new Promise<TokenAnswer>((resolve) => { answer = resolve; })
      );
      useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv1", livekitToken: null });

      const pending = useVoiceStore.getState().fetchVoiceToken("vc");
      await Promise.resolve();
      useVoiceStore.setState({ currentVoiceChannelId: null }); // force disconnect lands
      answer({ success: true, data: token } as TokenAnswer);
      const outcome = await pending;

      expect("token" in outcome && useVoiceStore.getState().applyVoiceToken("vc", outcome.token)).toBe(false);
      expect(useVoiceStore.getState().livekitToken).toBeNull();
    });

    it("should write the token while the user is still in the channel", () => {
      useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv1", livekitToken: null });

      expect(useVoiceStore.getState().applyVoiceToken("vc", token)).toBe(true);
      expect(useVoiceStore.getState().livekitToken).toBe("t");
    });
  });

  // A rejoin retries a token request only when there was no answer; a refusal is final.
  describe("fetchVoiceToken", () => {
    type TokenAnswer = Awaited<ReturnType<typeof voiceApi.getVoiceToken>>;

    beforeEach(() => {
      useVoiceStore.setState({ currentVoiceChannelId: "vc", currentVoiceServerId: "srv1", livekitToken: null });
    });

    it.each([
      ["no response", 0],
      ["a server error", 503],
      ["rate limiting", 429],
    ])("should call %s worth retrying", async (_name, httpStatus) => {
      vi.mocked(voiceApi.getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus } as TokenAnswer);

      expect(await useVoiceStore.getState().fetchVoiceToken("vc")).toEqual({ failure: "transient" });
    });

    it("should call a request that threw worth retrying", async () => {
      vi.mocked(voiceApi.getVoiceToken).mockRejectedValueOnce(new TypeError("Failed to fetch"));

      expect(await useVoiceStore.getState().fetchVoiceToken("vc")).toEqual({ failure: "transient" });
    });

    it("should call a refusal final", async () => {
      vi.mocked(voiceApi.getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus: 403 } as TokenAnswer);

      expect(await useVoiceStore.getState().fetchVoiceToken("vc")).toEqual({ failure: "refused" });
    });

    it("should not connect: the token is returned, not written", async () => {
      vi.mocked(voiceApi.getVoiceToken).mockResolvedValueOnce({ success: true, data: { token: "t", url: "wss://lk", channel_id: "vc" } } as TokenAnswer);

      expect(await useVoiceStore.getState().fetchVoiceToken("vc")).toHaveProperty("token");
      expect(useVoiceStore.getState().livekitToken).toBeNull();
    });
  });

  // The rejoin's 90 s window runs from when the connection started trying to come back — the SDK's
  // own attempts included — so a later mark must not move it.
  describe("voice reconnecting", () => {
    it("should keep the first moment the connection started coming back", () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(1_000);
        const first = useVoiceStore.getState().markVoiceReconnecting();
        vi.setSystemTime(45_000);

        expect(useVoiceStore.getState().markVoiceReconnecting()).toBe(first);
        expect(first).toBe(1_000);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should clear when the connection is back or the user is out of voice", () => {
      useVoiceStore.getState().markVoiceReconnecting();
      useVoiceStore.getState().clearVoiceReconnecting();
      expect(useVoiceStore.getState().voiceReconnectingSince).toBeNull();

      useVoiceStore.setState({ currentVoiceChannelId: "vc" });
      useVoiceStore.getState().markVoiceReconnecting();
      useVoiceStore.getState().leaveVoiceChannel();
      expect(useVoiceStore.getState().voiceReconnectingSince).toBeNull();
    });
  });

  describe("handleVoiceStatesSync", () => {
    it("should group states by channel_id", () => {
      useVoiceStore.getState().handleVoiceStatesSync([
        { user_id: "u1", channel_id: "ch1", username: "alice", display_name: "Alice", avatar_url: "", is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false },
        { user_id: "u2", channel_id: "ch1", username: "bob", display_name: "Bob", avatar_url: "", is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false },
        { user_id: "u3", channel_id: "ch2", username: "carol", display_name: "Carol", avatar_url: "", is_muted: true, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false },
      ]);
      const states = useVoiceStore.getState().voiceStates;
      expect(states["ch1"]).toHaveLength(2);
      expect(states["ch2"]).toHaveLength(1);
    });
  });

  describe("handleVoiceServerStatesSync", () => {
    const vs = (user_id: string, channel_id: string, server_id: string) => ({
      user_id, channel_id, server_id, username: user_id, display_name: user_id, avatar_url: "",
      is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false,
    });

    it("should drop a server's channels that are no longer sent, with their timers", () => {
      useVoiceStore.setState({
        voiceStates: { hidden: [vs("spy", "hidden", "srv1")], open: [vs("u1", "open", "srv1")] },
        channelTimers: { hidden: 100, open: 200 },
      });

      useVoiceStore.getState().handleVoiceServerStatesSync("srv1", [vs("u1", "open", "srv1")], { open: 200 });

      const { voiceStates, channelTimers } = useVoiceStore.getState();
      expect(voiceStates.hidden).toBeUndefined();
      expect(voiceStates.open).toHaveLength(1);
      expect(channelTimers).toEqual({ open: 200 });
    });

    it("should add channels that became visible", () => {
      useVoiceStore.getState().handleVoiceServerStatesSync("srv1", [vs("u2", "granted", "srv1")], { granted: 300 });

      expect(useVoiceStore.getState().voiceStates.granted).toHaveLength(1);
      expect(useVoiceStore.getState().channelTimers.granted).toBe(300);
    });

    it("should leave other servers' calls untouched", () => {
      useVoiceStore.setState({
        voiceStates: { a: [vs("u1", "a", "srv1")], b: [vs("u2", "b", "srv2")] },
        channelTimers: { a: 1, b: 2 },
      });

      useVoiceStore.getState().handleVoiceServerStatesSync("srv1", [], {});

      const { voiceStates, channelTimers } = useVoiceStore.getState();
      expect(voiceStates.a).toBeUndefined();
      expect(voiceStates.b).toHaveLength(1);
      expect(channelTimers).toEqual({ b: 2 });
    });
  });

  // ─── Active Speakers ───

  describe("setActiveSpeakers", () => {
    it("should set active speakers map from array", () => {
      useVoiceStore.getState().setActiveSpeakers(["u1", "u3"]);
      const speakers = useVoiceStore.getState().activeSpeakers;
      expect(speakers["u1"]).toBe(true);
      expect(speakers["u3"]).toBe(true);
      expect(speakers["u2"]).toBeUndefined();
    });

    it("should clear speakers when empty array", () => {
      useVoiceStore.getState().setActiveSpeakers(["u1"]);
      useVoiceStore.getState().setActiveSpeakers([]);
      expect(useVoiceStore.getState().activeSpeakers).toEqual({});
    });
  });

  // ─── Screen Share Viewer Updates ───

  describe("handleScreenShareViewerUpdate", () => {
    it("should set viewer count", () => {
      useVoiceStore.getState().handleScreenShareViewerUpdate({
        streamer_user_id: "u1",
        channel_id: "ch1",
        viewer_count: 3,
        viewer_user_id: "u2",
        action: "watch",
      });
      expect(useVoiceStore.getState().screenShareViewers["u1"]).toBe(3);
    });

    it("should remove entry when viewer count is 0", () => {
      useVoiceStore.setState({ screenShareViewers: { u1: 2 } });
      useVoiceStore.getState().handleScreenShareViewerUpdate({
        streamer_user_id: "u1",
        channel_id: "ch1",
        viewer_count: 0,
        viewer_user_id: "u2",
        action: "unwatch",
      });
      expect(useVoiceStore.getState().screenShareViewers["u1"]).toBeUndefined();
    });
  });

  // ─── Force Disconnect / Replace ───

  describe("handleForceDisconnect", () => {
    it("should clear all voice connection state", () => {
      useVoiceStore.setState({
        currentVoiceChannelId: "ch1",
        livekitUrl: "wss://lk.example.com",
        livekitToken: "tok",
        isMuted: true,
        isDeafened: true,
        isStreaming: true,
      });
      useVoiceStore.getState().handleForceDisconnect();
      const state = useVoiceStore.getState();
      expect(state.currentVoiceChannelId).toBeNull();
      expect(state.livekitUrl).toBeNull();
      expect(state.livekitToken).toBeNull();
      // isMuted/isDeafened are intentionally preserved across sessions (Discord-like).
      expect(state.isMuted).toBe(true);
      expect(state.isDeafened).toBe(true);
      expect(state.isStreaming).toBe(false);
    });
  });

  // A forced exit (admin kick, refused join, AFK, deleted channel or server, a drop the server says
  // not to rejoin) must leave the client exactly as a normal leave does. Before, these paths kept
  // the native share streaming and carried server mute/deafen into the next channel.
  describe("forced exits clean up like a leave", () => {
    type ElectronWindow = { electronAPI?: { stopGameCapture: () => Promise<void> } };

    const exits: Array<[string, () => void]> = [
      ["force disconnect", () => useVoiceStore.getState().handleForceDisconnect()],
      ["AFK kick", () => useVoiceStore.getState().handleAFKKick("General", "Home")],
      ["replaced", () => useVoiceStore.getState().handleVoiceReplaced("ch1")],
      ["leave", () => useVoiceStore.getState().leaveVoiceChannel()],
    ];

    let stopGameCapture: ReturnType<typeof vi.fn<() => Promise<void>>>;

    beforeEach(() => {
      stopGameCapture = vi.fn(async (): Promise<void> => {});
      (window as unknown as ElectronWindow).electronAPI = { stopGameCapture };
      useVoiceStore.setState({
        currentVoiceChannelId: "ch1",
        currentVoiceServerId: "srv1",
        isNativeCapturing: true,
        nativeCapture: { engine: "smooth", startedAt: 1 },
        pickedShareSourceId: "screen:1",
        isServerMuted: true,
        isServerDeafened: true,
      });
    });

    afterEach(() => {
      delete (window as unknown as ElectronWindow).electronAPI;
    });

    it.each(exits)("should stop a running native share on %s", (_name, exit) => {
      exit();

      expect(stopGameCapture).toHaveBeenCalledTimes(1);
      const s = useVoiceStore.getState();
      expect(s.isNativeCapturing).toBe(false);
      expect(s.nativeCapture).toBeNull();
      expect(s.pickedShareSourceId).toBeNull();
    });

    it.each(exits)("should not carry server mute or deafen into the next channel after %s", (_name, exit) => {
      exit();

      const s = useVoiceStore.getState();
      expect(s.isServerMuted).toBe(false);
      expect(s.isServerDeafened).toBe(false);
    });

    it.each(exits)("should leave no voice connection behind after %s", (_name, exit) => {
      exit();

      const s = useVoiceStore.getState();
      expect(s.currentVoiceChannelId).toBeNull();
      expect(s.currentVoiceServerId).toBeNull();
      expect(s.livekitToken).toBeNull();
    });

    it("should not cancel a join the user started elsewhere when a forced exit arrives", () => {
      const generation = useVoiceStore.getState()._joinGeneration;

      useVoiceStore.getState().handleForceDisconnect();

      expect(useVoiceStore.getState()._joinGeneration).toBe(generation);
    });

    it("should keep the AFK notice and the replaced flag their own paths set", () => {
      useVoiceStore.getState().handleAFKKick("General", "Home");
      expect(useVoiceStore.getState().afkKickInfo).toEqual({ channelName: "General", serverName: "Home" });

      useVoiceStore.setState({ currentVoiceChannelId: "ch1" });
      useVoiceStore.getState().handleVoiceReplaced("ch1");
      expect(useVoiceStore.getState().wasReplaced).toBe(true);
    });
  });

  describe("handleVoiceReplaced", () => {
    it("should set wasReplaced flag and clear connection", () => {
      useVoiceStore.setState({
        currentVoiceChannelId: "ch1",
        livekitUrl: "wss://lk.example.com",
      });
      useVoiceStore.getState().handleVoiceReplaced("ch1");
      const state = useVoiceStore.getState();
      expect(state.wasReplaced).toBe(true);
      expect(state.currentVoiceChannelId).toBeNull();
    });
  });

  // ─── User Info Update ───

  describe("updateUserInfo", () => {
    it("should update display name and avatar for a user in voice", () => {
      useVoiceStore.setState({
        voiceStates: {
          ch1: [
            { user_id: "u1", channel_id: "ch1", username: "alice", display_name: "Alice", avatar_url: "/old.png", is_muted: false, is_deafened: false, is_streaming: false, is_server_muted: false, is_server_deafened: false },
          ],
        },
      });
      useVoiceStore.getState().updateUserInfo("u1", "Alice Updated", "/new.png");
      const user = useVoiceStore.getState().voiceStates["ch1"][0];
      expect(user.display_name).toBe("Alice Updated");
      expect(user.avatar_url).toBe("/new.png");
    });

    it("should not modify state if user is not in voice", () => {
      useVoiceStore.setState({ voiceStates: {} });
      useVoiceStore.getState().updateUserInfo("u1", "New", "/new.png");
      expect(useVoiceStore.getState().voiceStates).toEqual({});
    });
  });

  // ─── Settings Actions ───

  describe("setStreaming", () => {
    it("should set streaming state", () => {
      useVoiceStore.getState().setStreaming(true);
      expect(useVoiceStore.getState().isStreaming).toBe(true);
      useVoiceStore.getState().setStreaming(false);
      expect(useVoiceStore.getState().isStreaming).toBe(false);
    });
  });

  describe("setRtt", () => {
    it("should set RTT value", () => {
      useVoiceStore.getState().setRtt(42);
      expect(useVoiceStore.getState().rtt).toBe(42);
    });
  });

  // ─── Local Mute ───

  describe("toggleLocalMute", () => {
    it("should mute user and save pre-mute volume", () => {
      useVoiceStore.setState({ userVolumes: { u1: 80 } });
      useVoiceStore.getState().toggleLocalMute("u1");
      const state = useVoiceStore.getState();
      expect(state.localMutedUsers["u1"]).toBe(true);
      expect(state.userVolumes["u1"]).toBe(0);
      expect(state.preMuteVolumes["u1"]).toBe(80);
    });

    it("should unmute user and restore pre-mute volume", () => {
      useVoiceStore.setState({
        localMutedUsers: { u1: true },
        userVolumes: { u1: 0 },
        preMuteVolumes: { u1: 80 },
      });
      useVoiceStore.getState().toggleLocalMute("u1");
      const state = useVoiceStore.getState();
      expect(state.localMutedUsers["u1"]).toBeUndefined();
      expect(state.userVolumes["u1"]).toBe(80);
      expect(state.preMuteVolumes["u1"]).toBeUndefined();
    });

    it("should default to 100 when no previous volume exists", () => {
      useVoiceStore.setState({ userVolumes: {}, preMuteVolumes: {}, localMutedUsers: {} });
      useVoiceStore.getState().toggleLocalMute("u1");
      expect(useVoiceStore.getState().preMuteVolumes["u1"]).toBe(100);

      useVoiceStore.getState().toggleLocalMute("u1");
      expect(useVoiceStore.getState().userVolumes["u1"]).toBe(100);
    });
  });

  // ─── Join Voice Channel ───

  describe("joinVoiceChannel", () => {
    beforeEach(() => {
      vi.mocked(voiceApi.getVoiceToken).mockResolvedValue({
        success: true,
        data: { token: "tok", url: "wss://lk.example.com", channel_id: "ch1" },
      });
    });

    it("should not force mute when joining in push_to_talk mode", async () => {
      useVoiceStore.setState({ inputMode: "push_to_talk", isMuted: false });
      await useVoiceStore.getState().joinVoiceChannel("ch1");
      const state = useVoiceStore.getState();
      expect(state.currentVoiceChannelId).toBe("ch1");
      expect(state.isMuted).toBe(false);
    });

    it("should preserve muted state when joining while muted", async () => {
      useVoiceStore.setState({ isMuted: true });
      await useVoiceStore.getState().joinVoiceChannel("ch1");
      const state = useVoiceStore.getState();
      expect(state.currentVoiceChannelId).toBe("ch1");
      expect(state.isMuted).toBe(true);
    });

    // Written with the channel: a re-assert sent before the join itself must name this call, or the
    // server reads it as the previous call coming back and moves the user back there.
    it("should name each call it starts with a new join id, together with the channel", async () => {
      const seen: (string | null)[] = [];
      const unsubscribe = useVoiceStore.subscribe((state, prev) => {
        if (state.currentVoiceChannelId !== prev.currentVoiceChannelId) seen.push(state.voiceJoinId);
      });
      await useVoiceStore.getState().joinVoiceChannel("ch1");
      const first = useVoiceStore.getState().voiceJoinId;
      await useVoiceStore.getState().joinVoiceChannel("ch2");
      unsubscribe();

      expect(first).toBeTruthy();
      expect(useVoiceStore.getState().voiceJoinId).not.toBe(first);
      expect(seen).toEqual([first, useVoiceStore.getState().voiceJoinId]);
    });

    it("should continue a call under its join id and acknowledgement", async () => {
      await useVoiceStore.getState().joinVoiceChannel("ch1", undefined, { joinId: "j-moved", acked: true });

      expect(useVoiceStore.getState().voiceJoinId).toBe("j-moved");
      expect(useVoiceStore.getState().voiceJoinAcked).toBe(true);
    });

    it("should hold a new call unacknowledged until the server applies its join", async () => {
      await useVoiceStore.getState().joinVoiceChannel("ch1");
      const joinId = useVoiceStore.getState().voiceJoinId!; // set by the join just made
      expect(useVoiceStore.getState().voiceJoinAcked).toBe(false);

      useVoiceStore.getState().acknowledgeVoiceJoin("another");
      expect(useVoiceStore.getState().voiceJoinAcked).toBe(false);
      useVoiceStore.getState().acknowledgeVoiceJoin(joinId);
      expect(useVoiceStore.getState().voiceJoinAcked).toBe(true);
    });

    it("should forget the join id when the call ends", async () => {
      await useVoiceStore.getState().joinVoiceChannel("ch1");
      useVoiceStore.getState().leaveVoiceChannel();

      expect(useVoiceStore.getState().voiceJoinId).toBeNull();
    });
  });

  // ─── Leave Voice Channel ───

  describe("leaveVoiceChannel", () => {
    it("should clear all connection state", () => {
      useVoiceStore.setState({
        currentVoiceChannelId: "ch1",
        livekitUrl: "wss://lk.example.com",
        livekitToken: "tok",
        isMuted: true,
        isDeafened: true,
        isStreaming: true,
        activeSpeakers: { u1: true },
        watchingScreenShares: { u2: true },
        screenShareViewers: { u2: 3 },
        rtt: 50,
      });
      useVoiceStore.getState().leaveVoiceChannel();
      const state = useVoiceStore.getState();
      expect(state.currentVoiceChannelId).toBeNull();
      expect(state.livekitUrl).toBeNull();
      expect(state.livekitToken).toBeNull();
      // isMuted/isDeafened are intentionally preserved across sessions (Discord-like).
      expect(state.isMuted).toBe(true);
      expect(state.isDeafened).toBe(true);
      expect(state.isStreaming).toBe(false);
      expect(state.activeSpeakers).toEqual({});
      expect(state.watchingScreenShares).toEqual({});
      expect(state.screenShareViewers).toEqual({});
      expect(state.rtt).toBe(0);
    });

    it("should send unwatch WS events for active screen shares", () => {
      const wsSend = vi.fn();
      useVoiceStore.setState({
        _wsSend: wsSend,
        watchingScreenShares: { u2: true, u3: true },
      });
      useVoiceStore.getState().leaveVoiceChannel();
      expect(wsSend).toHaveBeenCalledTimes(2);
      expect(wsSend).toHaveBeenCalledWith("screen_share_watch", {
        streamer_user_id: "u2",
        watching: false,
      });
      expect(wsSend).toHaveBeenCalledWith("screen_share_watch", {
        streamer_user_id: "u3",
        watching: false,
      });
    });
  });
});
