/**
 * A server move in the mobile apps: the native engine is handed the move over the old room and joins the
 * target by itself. The page used to answer the same move with a disconnect and a reconnect of its own,
 * which cut the engine's join and, in the iOS background, left the call down until the app came back
 * (measured 2026-12-11). The page now waits for the engine and moves the call itself only as a fallback.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const native = vi.hoisted(() => ({
  connect: vi.fn(async () => true),
  disconnect: vi.fn(async () => {}),
  stopShare: vi.fn(async () => {}),
}));

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({ playJoinSound: vi.fn(), playLeaveSound: vi.fn(), closeAudioContext: vi.fn() }));
vi.mock("../../api/voice", () => ({
  getVoiceToken: vi.fn(async (_serverId: string, channelId: string) => ({
    success: true,
    data: { token: "page-tok", url: "wss://lk", channel_id: channelId, move_key: "user-move-key" },
  })),
}));
vi.mock("../../api/client", async () => ({
  ...(await vi.importActual<typeof import("../../api/client")>("../../api/client")),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../../utils/devicePermissions", () => ({ ensureMicPermission: vi.fn(async () => true) }));
vi.mock("./p2pCallControl", () => ({ releaseCallReservation: vi.fn(async () => true), endP2PCallForVoice: vi.fn(async () => true) }));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  usesNativeVoice: () => true,
  nativeVoiceConnect: native.connect,
  nativeVoiceDisconnect: native.disconnect,
  stopNativeVoiceSession: () => void native.disconnect(),
  stopNativeScreenShare: native.stopShare,
  startVoiceCallService: vi.fn(async () => {}),
}));

import { handleServerVoiceMove, handleVoiceMoveFallback, adoptNativeVoiceMove, nativeVoiceMoveFailed } from "./voiceMove";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";
import type { ServerListItem } from "../../types";
import type { NativeVoiceMoved } from "../../utils/nativePlugins";

const SEQ = 1796986749069;

const moved = (channelId = "vc-new", seq = SEQ): NativeVoiceMoved => ({
  channelId,
  serverId: "srv-voice",
  channelName: "New",
  seq,
  url: "wss://lk-target",
  token: "native-tok",
  e2eePassphrase: "target-pass",
});

function openVoiceTabs(): string[] {
  return Object.values(useUIStore.getState().panels).flatMap((panel) => panel.tabs.filter((t) => t.type === "voice").map((t) => t.channelId));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(getVoiceToken).mockClear();
  native.connect.mockClear();
  native.disconnect.mockClear();
  native.stopShare.mockClear();
  // Fixture: id and name are what the move reads.
  const servers = [{ id: "srv-voice", name: "Voice home", icon_url: null }] as unknown as ServerListItem[];
  useServerStore.setState({ servers, activeServerId: "srv-voice", activeServer: null });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc-old",
    currentVoiceServerId: "srv-voice",
    livekitUrl: "wss://lk-old",
    livekitToken: "old",
    e2eePassphrase: "old-pass",
    isMuted: true,
    isDeafened: false,
    isServerMuted: true,
    isServerDeafened: false,
    isStreaming: false,
    voiceJoinId: "join-1",
    voiceJoinAcked: true,
    serverVoiceOwnership: false,
    watchingScreenShares: {},
    _pendingMove: null,
    _wsSend: vi.fn(),
  });
});

afterEach(() => {
  useVoiceStore.getState().leaveVoiceChannel();
  vi.useRealTimers();
});

/** A move the server hands to the native engine. */
const handed = (channelId = "vc-new", seq = SEQ) => ({ channelId, serverId: "srv-voice", seq, handover: true });
const fallback = (channelId = "vc-new", seq = SEQ) => ({ channelId, serverId: "srv-voice", seq });

describe("a server move in the mobile apps", () => {
  it("should not touch the call while the engine is following the move", () => {
    handleServerVoiceMove(handed(), vi.fn());

    expect(native.disconnect).not.toHaveBeenCalled();
    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
  });

  // A move the server re-answers a stale join with is not handed to the engine: nobody else will move it.
  it("should move the call itself at once for a move not handed to the engine", async () => {
    const sendJoin = vi.fn();

    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice", seq: SEQ }, sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new", expect.any(AbortSignal), undefined);
  });

  it("should take the engine's room as the call's when the engine reports the move", () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed(), sendJoin);

    adoptNativeVoiceMove(moved(), sendJoin);

    const state = useVoiceStore.getState();
    expect(state.currentVoiceChannelId).toBe("vc-new");
    expect([state.livekitUrl, state.livekitToken, state.e2eePassphrase]).toEqual(["wss://lk-target", "native-tok", "target-pass"]);
    expect(native.disconnect).not.toHaveBeenCalled();
    expect(native.connect).not.toHaveBeenCalled();
    expect(sendJoin).toHaveBeenCalledWith("vc-new");
    expect(openVoiceTabs()).toContain("vc-new");
  });

  it("should not move the call itself once the engine has moved it", () => {
    handleServerVoiceMove(handed(), vi.fn());
    adoptNativeVoiceMove(moved(), vi.fn());

    handleVoiceMoveFallback(fallback(), vi.fn());

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(native.connect).not.toHaveBeenCalled();
  });

  // Android: the page sleeps through the move and reads the engine's event and the server's signal on waking, in either order.
  it("should ignore the server's signal arriving after the engine's report", () => {
    const sendJoin = vi.fn();
    adoptNativeVoiceMove(moved(), sendJoin);

    handleServerVoiceMove(handed(), sendJoin);
    handleVoiceMoveFallback(fallback(), sendJoin);

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(sendJoin).toHaveBeenCalledTimes(1);
  });

  it("should keep the call's mute, deafen, server mute and join id", () => {
    useVoiceStore.setState({ isDeafened: true });

    adoptNativeVoiceMove(moved(), vi.fn());

    const state = useVoiceStore.getState();
    expect([state.isMuted, state.isDeafened, state.isServerMuted]).toEqual([true, true, true]);
    expect([state.voiceJoinId, state.voiceJoinAcked]).toEqual(["join-1", true]);
  });

  it("should stop watching the old room's shares and end the phone's own share", () => {
    const wsSend = vi.fn();
    useVoiceStore.setState({ _wsSend: wsSend, watchingScreenShares: { sharer: true }, isStreaming: true });

    adoptNativeVoiceMove(moved(), vi.fn());

    expect(wsSend).toHaveBeenCalledWith("screen_share_watch", { streamer_user_id: "sharer", watching: false });
    expect(useVoiceStore.getState().watchingScreenShares).toEqual({});
    expect(native.stopShare).toHaveBeenCalled();
    expect(useVoiceStore.getState().isStreaming).toBe(false);
  });

  // The engine reports the target room's shares just before nativeVoiceMoved (measured on Android); clearing
  // them on the move left a watched share undrawn.
  it("should keep the shares the engine reported for the new room", () => {
    const share = { userId: "sharer", identity: "sharer_ss", trackName: "screen" };
    useVoiceStore.getState().setNativeScreenShares([share]);

    adoptNativeVoiceMove(moved(), vi.fn());

    expect(useVoiceStore.getState().nativeScreenShares).toEqual([share]);
  });

  it("continues the acknowledged call when the phone wakes after the move grant expired", async () => {
    useVoiceStore.setState({ serverVoiceOwnership: true });
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed(), sendJoin);
    await vi.advanceTimersByTimeAsync(32_000);
    handleVoiceMoveFallback(fallback(), sendJoin);
    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new", expect.any(AbortSignal), {
      instance_id: expect.any(String), join_id: "join-1",
    });
    expect(native.connect).toHaveBeenCalledOnce();
  });

  it("should move the call itself on the server's fallback for the move it awaits", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed(), sendJoin);

    handleVoiceMoveFallback(fallback(), sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new", expect.any(AbortSignal), undefined);
    // The engine is given its user's move key with every join.
    expect((native.connect.mock.calls[0] as unknown[])[5]).toBe("user-move-key");
  });

  it("should move the call itself at once when the engine reports it could not", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed(), sendJoin);

    nativeVoiceMoveFailed({ channelId: "vc-new", serverId: "srv-voice", channelName: "New", seq: SEQ }, sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    handleVoiceMoveFallback(fallback(), sendJoin);
    expect(getVoiceToken).toHaveBeenCalledTimes(1);
  });

  // The engine failed an earlier move than the one awaited: the page moves the call to the latest it knows.
  it("should follow the latest move when the engine reports an earlier one failed", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed("vc-b", SEQ), sendJoin);
    handleServerVoiceMove(handed("vc-c", SEQ + 1), sendJoin);

    nativeVoiceMoveFailed({ channelId: "vc-b", serverId: "srv-voice", channelName: "B", seq: SEQ }, sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-c"));
  });

  it("should not join after the user left while waiting", () => {
    handleServerVoiceMove(handed(), vi.fn());

    useVoiceStore.getState().leaveVoiceChannel();
    handleVoiceMoveFallback(fallback(), vi.fn());

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });

  // A switch of the user's own while the move was awaited is a new call: the move's fallback is not for it.
  it("should not follow a fallback after the user switched channel themselves", () => {
    handleServerVoiceMove(handed("vc-moved"), vi.fn());

    useVoiceStore.getState()._moveSession({
      channelId: "vc-own", serverId: "srv-voice", url: "wss://lk", token: "own", e2eePassphrase: null, newCall: true,
    });
    handleVoiceMoveFallback(fallback("vc-moved"), vi.fn());

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-own");
  });

  it("should ignore the engine's report in an app that is no longer in a call", () => {
    useVoiceStore.getState().leaveVoiceChannel();
    const sendJoin = vi.fn();

    adoptNativeVoiceMove(moved(), sendJoin);

    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
    expect(sendJoin).not.toHaveBeenCalled();
  });

  // A second move before the engine reported the first: the first report must not cancel the wait for the second.
  it("should keep waiting for a later move when the engine reports an earlier one", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove(handed("vc-b", SEQ), sendJoin);
    handleServerVoiceMove(handed("vc-c", SEQ + 1), sendJoin);

    adoptNativeVoiceMove(moved("vc-b", SEQ), sendJoin);
    handleVoiceMoveFallback(fallback("vc-c", SEQ + 1), sendJoin);

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-c"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-c", expect.any(AbortSignal), undefined);
  });

  // Two moves while asleep, both followed by the engine; on waking its report came before the server's
  // signals. A wait for the earlier move must not survive the later one and pull the call back.
  it("should drop the wait for an earlier move when the server's latest move is where the call is", () => {
    const sendJoin = vi.fn();
    adoptNativeVoiceMove(moved("vc-c", SEQ + 1), sendJoin);

    handleServerVoiceMove(handed("vc-b", SEQ), sendJoin);
    handleServerVoiceMove(handed("vc-c", SEQ + 1), sendJoin);
    handleVoiceMoveFallback(fallback("vc-b", SEQ), sendJoin);

    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-c");
    expect(useVoiceStore.getState()._pendingMove).toBeNull();
    expect(getVoiceToken).not.toHaveBeenCalled();
  });
});
