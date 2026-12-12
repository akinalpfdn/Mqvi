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
vi.mock("./p2pCallControl", () => ({ endP2PCallForVoice: vi.fn(async () => true) }));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  usesNativeVoice: () => true,
  nativeVoiceConnect: native.connect,
  nativeVoiceDisconnect: native.disconnect,
  stopNativeVoiceSession: () => void native.disconnect(),
  stopNativeScreenShare: native.stopShare,
  startVoiceCallService: vi.fn(async () => {}),
}));

import { handleServerVoiceMove, adoptNativeVoiceMove, nativeVoiceMoveFailed, NATIVE_MOVE_WAIT_MS } from "./voiceMove";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";
import type { ServerListItem } from "../../types";
import type { NativeVoiceMoved } from "../../utils/nativePlugins";

const moved = (channelId = "vc-new"): NativeVoiceMoved => ({
  channelId,
  serverId: "srv-voice",
  channelName: "New",
  seq: 1796986749069,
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
    watchingScreenShares: {},
    _nativeMoveWait: null,
    _wsSend: vi.fn(),
  });
});

afterEach(() => {
  useVoiceStore.getState().leaveVoiceChannel();
  vi.useRealTimers();
});

describe("a server move in the mobile apps", () => {
  it("should not touch the call while the engine is following the move", () => {
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    expect(native.disconnect).not.toHaveBeenCalled();
    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
  });

  it("should take the engine's room as the call's when the engine reports the move", () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, sendJoin);

    adoptNativeVoiceMove(moved(), sendJoin);

    const state = useVoiceStore.getState();
    expect(state.currentVoiceChannelId).toBe("vc-new");
    expect([state.livekitUrl, state.livekitToken, state.e2eePassphrase]).toEqual(["wss://lk-target", "native-tok", "target-pass"]);
    expect(native.disconnect).not.toHaveBeenCalled();
    expect(native.connect).not.toHaveBeenCalled();
    expect(sendJoin).toHaveBeenCalledWith("vc-new");
    expect(openVoiceTabs()).toContain("vc-new");
  });

  it("should not move the call itself later once the engine has moved it", () => {
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());
    adoptNativeVoiceMove(moved(), vi.fn());

    vi.advanceTimersByTime(NATIVE_MOVE_WAIT_MS * 2);

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(native.connect).not.toHaveBeenCalled();
  });

  // Android: the page sleeps through the move and reads the engine's event and the server's signal on waking, in either order.
  it("should ignore the server's signal arriving after the engine's report", () => {
    const sendJoin = vi.fn();
    adoptNativeVoiceMove(moved(), sendJoin);

    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, sendJoin);
    vi.advanceTimersByTime(NATIVE_MOVE_WAIT_MS * 2);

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

  it("should move the call itself when the engine does not report back in time", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, sendJoin);

    await vi.advanceTimersByTimeAsync(NATIVE_MOVE_WAIT_MS);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new");
    // The engine is given its user's move key with every join.
    expect((native.connect.mock.calls[0] as unknown[])[5]).toBe("user-move-key");
  });

  // The server sends the hand-over again at 8 s to an engine that ignored it mid-join, and the engine joins
  // about a second later: a page that moved the call itself at 10 s cut that join.
  it("should not move the call itself before the server's second hand-over could be followed", async () => {
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.advanceTimersByTimeAsync(17_000);

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(native.connect).not.toHaveBeenCalled();
  });

  it("should move the call itself at once when the engine reports it could not", async () => {
    const sendJoin = vi.fn();
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, sendJoin);

    nativeVoiceMoveFailed({ channelId: "vc-new", serverId: "srv-voice", channelName: "New", seq: 1 }, sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(getVoiceToken).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(NATIVE_MOVE_WAIT_MS * 2);
    expect(getVoiceToken).toHaveBeenCalledTimes(1);
  });

  it("should not join after the user left while waiting", async () => {
    handleServerVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    useVoiceStore.getState().leaveVoiceChannel();
    await vi.advanceTimersByTimeAsync(NATIVE_MOVE_WAIT_MS * 2);

    expect(getVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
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
    handleServerVoiceMove({ channelId: "vc-b", serverId: "srv-voice" }, sendJoin);
    handleServerVoiceMove({ channelId: "vc-c", serverId: "srv-voice" }, sendJoin);

    adoptNativeVoiceMove(moved("vc-b"), sendJoin);
    await vi.advanceTimersByTimeAsync(NATIVE_MOVE_WAIT_MS);

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-c"));
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-c");
  });

  // Two moves while asleep, both followed by the engine; on waking its report came before the server's
  // signals. The wait the first signal started outlived the second and pulled the call back to B.
  it("should drop the wait for an earlier move when the server's latest move is where the call is", async () => {
    const sendJoin = vi.fn();
    adoptNativeVoiceMove(moved("vc-c"), sendJoin);

    handleServerVoiceMove({ channelId: "vc-b", serverId: "srv-voice" }, sendJoin);
    handleServerVoiceMove({ channelId: "vc-c", serverId: "srv-voice" }, sendJoin);
    await vi.advanceTimersByTimeAsync(NATIVE_MOVE_WAIT_MS * 2);

    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-c");
    expect(useVoiceStore.getState()._nativeMoveWait).toBeNull();
    expect(getVoiceToken).not.toHaveBeenCalled();
  });
});
