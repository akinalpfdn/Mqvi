/**
 * The user clicking another voice channel while in a call used to end the call and join again: the
 * voice panel and the voice tab closed for the time the token took (seen 2026-12-11). The switch now
 * fetches the target's token first and swaps the call's room under it, falling back to the old way.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

import { renderHook } from "@testing-library/react";
import { useVoice } from "../../hooks/useVoice";

const h = vi.hoisted(() => ({
  native: false,
  connect: vi.fn(async () => true),
  startService: vi.fn(),
  disconnect: vi.fn(async () => {}),
  endP2PCall: vi.fn(async () => true),
  announceVoiceLeave: vi.fn(),
}));

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({ playJoinSound: vi.fn(), playLeaveSound: vi.fn(), closeAudioContext: vi.fn() }));
vi.mock("../../api/voice", () => ({
  getVoiceToken: vi.fn(async (_serverId: string, channelId: string) => ({
    success: true,
    data: { token: `tok-${channelId}`, url: "wss://lk", channel_id: channelId, move_key: "user-move-key" },
  })),
}));
vi.mock("../../api/client", async () => ({
  ...(await vi.importActual<typeof import("../../api/client")>("../../api/client")),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../../utils/devicePermissions", () => ({ ensureMicPermission: vi.fn(async () => true) }));
vi.mock("./p2pCallControl", () => ({ endP2PCallForVoice: h.endP2PCall, releaseCallReservation: vi.fn(async () => true) }));
vi.mock("./voiceLeaveOutbox", () => ({ announceVoiceLeave: h.announceVoiceLeave }));
vi.mock("../../utils/nativePlugins", async () => ({
  ...(await vi.importActual<typeof import("../../utils/nativePlugins")>("../../utils/nativePlugins")),
  usesNativeVoice: () => h.native,
  nativeVoiceConnect: h.connect,
  startVoiceCallService: h.startService,
  nativeVoiceDisconnect: h.disconnect,
  stopNativeVoiceSession: () => void h.disconnect(),
}));

import { switchVoiceChannel } from "./voiceSwitch";
import { followVoiceMove } from "./voiceMove";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { useAuthStore } from "../authStore";
import type { ServerListItem, User, VoiceState } from "../../types";

const disconnectForMove = vi.fn(async () => {});

/** Every value the call's channel took while the switch ran. */
function recordChannels(): (string | null)[] {
  const seen: (string | null)[] = [];
  useVoiceStore.subscribe((state) => seen.push(state.currentVoiceChannelId));
  return seen;
}

beforeEach(() => {
  h.native = false;
  h.connect.mockClear();
  h.startService.mockClear();
  h.disconnect.mockClear();
  h.endP2PCall.mockReset().mockResolvedValue(true);
  h.announceVoiceLeave.mockReset();
  vi.mocked(getVoiceToken).mockClear();
  disconnectForMove.mockReset();
  // Fixture: the id is what the store reads.
  useAuthStore.setState({ user: { id: "me" } as User });
  const servers = [{ id: "srv", name: "Server", icon_url: null }] as unknown as ServerListItem[];
  useServerStore.setState({ servers, activeServerId: "srv", activeServer: null });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc-old",
    currentVoiceServerId: "srv",
    livekitUrl: "wss://lk",
    livekitToken: "tok-vc-old",
    isMuted: true,
    isDeafened: false,
    isServerMuted: true,
    isServerDeafened: true,
    voiceJoinId: "join-old",
    serverVoiceOwnership: false,
    voiceJoinAcked: true,
    // Fixture: only the field the scrub reads.
    voiceStates: { "vc-old": [{ user_id: "me" } as VoiceState, { user_id: "friend" } as VoiceState] },
    watchingScreenShares: {},
    _wsSend: vi.fn(),
    _voiceRoomControl: { disconnectForMove },
  });
});

describe("a channel switch on web and desktop", () => {
  it("should never read as out of voice", async () => {
    const seen = recordChannels();

    expect(await switchVoiceChannel("vc-new", vi.fn())).toBe("switched");

    expect(seen).not.toContain(null);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new");
    expect(useVoiceStore.getState().livekitToken).toBe("tok-vc-new");
  });

  it("should disconnect the old room before the new token is handed to it", async () => {
    let tokenWhenDisconnected: string | null = null;
    disconnectForMove.mockImplementationOnce(async () => {
      tokenWhenDisconnected = useVoiceStore.getState().livekitToken;
    });

    await switchVoiceChannel("vc-new", vi.fn());

    expect(tokenWhenDisconnected).toBe("tok-vc-old");
  });

  it("should start a new call: its own join id, no server mute or deafen from the old one", async () => {
    await switchVoiceChannel("vc-new", vi.fn());

    const state = useVoiceStore.getState();
    expect(state.voiceJoinId).not.toBe("join-old");
    expect(state.voiceJoinAcked).toBe(false);
    expect([state.isServerMuted, state.isServerDeafened]).toEqual([false, false]);
    expect(state.isMuted).toBe(true);
  });

  // The server ignores a leave of a join id it has not seen: sent with the new call's, it kept the user in the old channel.
  it("should tell the server it left the old channel, naming the old call", async () => {
    const sendVoiceLeave = vi.fn();

    await switchVoiceChannel("vc-new", sendVoiceLeave);

    expect(sendVoiceLeave).toHaveBeenCalledWith("vc-old", "channel_switch", "join-old");
  });

  // A list one row short until the server's join arrived made a sidebar scrolled to the bottom jump.
  it("should move our entry to the new channel's list without the lists ever getting shorter", async () => {
    const rows: number[] = [];
    useVoiceStore.subscribe((state) => rows.push(Object.values(state.voiceStates).flat().length));

    await switchVoiceChannel("vc-new", vi.fn());

    const { voiceStates } = useVoiceStore.getState();
    expect(voiceStates["vc-old"].map((s) => s.user_id)).toEqual(["friend"]);
    expect(voiceStates["vc-new"].map((s) => [s.user_id, s.channel_id, s.is_server_muted])).toEqual([["me", "vc-new", false]]);
    expect(rows.every((count) => count === 2)).toBe(true);
  });

  // Leaving first and then failing to join dropped the user out of voice altogether.
  it("should keep the call when the target refuses the user", async () => {
    vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, error: "forbidden", httpStatus: 403 } as Awaited<ReturnType<typeof getVoiceToken>>);
    const sendVoiceLeave = vi.fn();

    expect(await switchVoiceChannel("vc-new", sendVoiceLeave)).toBe("kept");

    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(sendVoiceLeave).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
    expect(useVoiceStore.getState().voiceJoinId).toBe("join-old");
  });

  it("should keep the call when the target's token cannot be had", async () => {
    vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, error: "offline", httpStatus: 503 } as Awaited<ReturnType<typeof getVoiceToken>>);
    const sendVoiceLeave = vi.fn();

    expect(await switchVoiceChannel("vc-new", sendVoiceLeave)).toBe("kept");

    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(sendVoiceLeave).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
  });

  it("should leave the old way to an app whose room cannot be reached", async () => {
    useVoiceStore.setState({ _voiceRoomControl: null });

    expect(await switchVoiceChannel("vc-new", vi.fn())).toBe("unavailable");
    expect(getVoiceToken).not.toHaveBeenCalled();
  });

  // A call ringing while the user switched kept ringing, and its answer took them out of the new channel.
  it("should end a direct call, as a join does", async () => {
    expect(await switchVoiceChannel("vc-new", vi.fn())).toBe("switched");

    expect(h.endP2PCall).toHaveBeenCalled();
  });

  it("should stay in the call when the direct call cannot be ended", async () => {
    h.endP2PCall.mockResolvedValueOnce(false);

    expect(await switchVoiceChannel("vc-new", vi.fn())).toBe("abandoned");

    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
  });

  it("should give way to a leave made while the token was on its way", async () => {
    let answer: (value: Awaited<ReturnType<typeof getVoiceToken>>) => void = () => {};
    vi.mocked(getVoiceToken).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));

    const switching = switchVoiceChannel("vc-new", vi.fn());
    await vi.waitFor(() => expect(getVoiceToken).toHaveBeenCalled());
    useVoiceStore.getState().leaveVoiceChannel();
    answer({ success: true, data: { token: "tok-vc-new", url: "wss://lk", channel_id: "vc-new" } } as Awaited<ReturnType<typeof getVoiceToken>>);

    expect(await switching).toBe("abandoned");
    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });
});

describe("a channel switch in the mobile apps", () => {
  beforeEach(() => {
    h.native = true;
    useVoiceStore.setState({ _voiceRoomControl: null });
  });

  it.each(["denied", "switched", "left"])("finishes only the surviving native join after a second action (%s)", async (action) => {
    useVoiceStore.getState().leaveVoiceChannel();
    let finish!: (value: boolean) => void;
    h.connect.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    const sendVoiceJoin = vi.fn();
    const { result } = renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave: vi.fn(), sendVoiceStateUpdate: vi.fn() }));
    const first = result.current.joinVoice("first");
    await vi.waitFor(() => expect(h.connect).toHaveBeenCalledOnce());
    if (action === "left") result.current.leaveVoice();
    else {
      if (action === "denied") {
        vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus: 403, error: "denied" } as Awaited<ReturnType<typeof getVoiceToken>>);
      }
      await result.current.joinVoice("second");
    }
    finish(true);
    await first;
    const surviving = action === "left" ? null : action === "denied" ? "first" : "second";
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe(surviving);
    expect(sendVoiceJoin.mock.calls).toEqual(surviving ? [[surviving, "join"]] : []);
    expect(h.startService).toHaveBeenCalledTimes(surviving ? 1 : 0);
  });

  it("should hand the engine the new room without disconnecting it first", async () => {
    const seen = recordChannels();

    expect(await switchVoiceChannel("vc-new", vi.fn())).toBe("switched");

    expect(h.disconnect).not.toHaveBeenCalled();
    // The engine follows only the moves its user's key authenticates.
    expect(h.connect).toHaveBeenCalledWith("wss://lk", "tok-vc-new", true, false, null, "user-move-key");
    expect(seen).not.toContain(null);
  });

  // The server's leave removes us from the old room in LiveKit; an engine still there read it as a drop.
  it("should tell the server it left the old channel only once the engine is in the new room", async () => {
    const sendVoiceLeave = vi.fn();
    let leftBeforeConnected = false;
    h.connect.mockImplementationOnce(async () => {
      leftBeforeConnected = sendVoiceLeave.mock.calls.length > 0;
      return true;
    });

    await switchVoiceChannel("vc-new", sendVoiceLeave);

    expect(leftBeforeConnected).toBe(false);
    expect(sendVoiceLeave).toHaveBeenCalledWith("vc-old", "channel_switch", "join-old");
  });

  it("should end the call, and say so, when the engine cannot join the new room", async () => {
    h.connect.mockRejectedValueOnce(new Error("timeout"));
    const sendVoiceLeave = vi.fn();

    expect(await switchVoiceChannel("vc-new", sendVoiceLeave)).toBe("failed");

    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
    // Ends the old call for good: over HTTP as well, and naming it.
    expect(h.announceVoiceLeave).toHaveBeenCalledWith("vc-old", "connect_failed", "join-old");
    expect(sendVoiceLeave).not.toHaveBeenCalled();
  });

  it("should leave a connect cut short by a newer switch to that switch", async () => {
    h.connect.mockImplementationOnce(async () => {
      // A second click while the first switch is joining.
      useVoiceStore.setState({ _joinGeneration: useVoiceStore.getState()._joinGeneration + 1, currentVoiceChannelId: "vc-third" });
      throw new Error("voice room replaced while connecting");
    });
    const sendVoiceLeave = vi.fn();

    expect(await switchVoiceChannel("vc-new", sendVoiceLeave)).toBe("abandoned");

    expect(sendVoiceLeave).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-third");
  });

  // The engine followed a server move while the switch was joining: the page hears of it only after the
  // connect is refused, and ending the call then cut a healthy engine out of the target.
  it("should leave a connect the engine replaced with a server move to that move", async () => {
    h.connect.mockRejectedValueOnce(Object.assign(new Error("Replaced while connecting"), { code: "replaced" }));
    const sendVoiceLeave = vi.fn();

    expect(await switchVoiceChannel("vc-new", sendVoiceLeave)).toBe("abandoned");

    expect(h.announceVoiceLeave).not.toHaveBeenCalled();
    expect(sendVoiceLeave).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new");
  });
});

it("retains the committed switch when a subsequent target refuses entry during disconnect", async () => {
  let complete = () => {};
  disconnectForMove.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
  const first = switchVoiceChannel("b", vi.fn());
  await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalled());
  vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus: 403, error: "denied" } as Awaited<ReturnType<typeof getVoiceToken>>);
  const next = switchVoiceChannel("c", vi.fn());
  complete();
  expect(await first).toBe("switched");
  expect(await next).toBe("kept");
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("b");
});

it("uses the latest channel when two clicks arrive during disconnect", async () => {
  let complete = () => {};
  disconnectForMove.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
  const first = switchVoiceChannel("b", vi.fn());
  await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalled());
  const skipped = switchVoiceChannel("c", vi.fn());
  const last = switchVoiceChannel("d", vi.fn());
  complete();
  expect(await Promise.all([first, skipped, last])).toEqual(["switched", "abandoned", "switched"]);
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("d");
});

describe("queued clicks across a moderator's fallback", () => {
  it("does not restart voice after a forced exit while waiting for the move", async () => {
    const sendVoiceJoin = vi.fn();
    const { result } = renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave: vi.fn(), sendVoiceStateUpdate: vi.fn() }));
    followVoiceMove({ channelId: "target" }, vi.fn());
    const next = result.current.joinVoice("last");
    useVoiceStore.getState().handleForceDisconnect();
    await next;
    expect(sendVoiceJoin).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });

  it("releases the last click if the fallback token never arrives", async () => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({ serverVoiceOwnership: true });
      vi.mocked(getVoiceToken)
        .mockResolvedValueOnce({ success: false, httpStatus: 503, error: "offline" } as Awaited<ReturnType<typeof getVoiceToken>>)
        .mockImplementationOnce(() => new Promise(() => {}));
      const sendVoiceJoin = vi.fn();
      const { result } = renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave: vi.fn(), sendVoiceStateUpdate: vi.fn() }));
      followVoiceMove({ channelId: "target" }, vi.fn());
      const last = result.current.joinVoice("last");
      await vi.advanceTimersByTimeAsync(10_010);
      expect(sendVoiceJoin.mock.calls).toEqual([["last", "join"]]);
      await last;
    } finally { vi.useRealTimers(); }
  });

  it.each(["token", "disconnect", "both", "leave"])("keeps the latest intent after %s", async (failure) => {
    const denied = { success: false, httpStatus: 503, error: "offline" } as Awaited<ReturnType<typeof getVoiceToken>>;
    if (failure === "token" || failure === "both") vi.mocked(getVoiceToken).mockResolvedValueOnce(denied);
    else disconnectForMove.mockRejectedValueOnce(new Error("room busy"));
    if (failure === "both") vi.mocked(getVoiceToken).mockResolvedValueOnce(denied);
    const sendVoiceJoin = vi.fn();
    const sendVoiceLeave = vi.fn();
    const moved = vi.fn();
    const { result } = renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave, sendVoiceStateUpdate: vi.fn() }));
    followVoiceMove({ channelId: "target" }, moved);
    const skipped = result.current.joinVoice("skipped");
    const last = result.current.joinVoice("last");
    if (failure === "leave") result.current.leaveVoice();
    await Promise.all([skipped, last]);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe(failure === "leave" ? null : "last");
    expect(sendVoiceJoin.mock.calls).toEqual(failure === "leave" ? [] : [["last", "join"]]);
    if (failure === "both" || failure === "leave") {
      expect(moved).not.toHaveBeenCalled();
      expect(sendVoiceLeave).not.toHaveBeenCalled();
    } else {
      expect(moved).toHaveBeenCalledWith("target");
      expect(sendVoiceLeave).toHaveBeenCalledWith("target", "channel_switch", "join-old");
    }
  });
});

describe("a rejected desktop disconnect through the join hook", () => {
  function start() {
    let fail!: () => void;
    disconnectForMove.mockImplementationOnce(() => new Promise<void>((_, reject) => {
      fail = () => reject(new Error("old room failed to disconnect"));
    }));
    const sendVoiceJoin = vi.fn();
    const sendVoiceLeave = vi.fn();
    const { result } = renderHook(() => useVoice({ sendVoiceJoin, sendVoiceLeave, sendVoiceStateUpdate: vi.fn() }));
    return { ...result.current, fail: () => fail(), sendVoiceJoin, sendVoiceLeave };
  }

  it.each([false, true])("only commits the last queued target (second disconnect fails: %s)", async (again) => {
    const voice = start();
    const first = voice.joinVoice("b");
    await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
    const skipped = voice.joinVoice("c");
    const last = voice.joinVoice("d");
    if (again) disconnectForMove.mockRejectedValueOnce(new Error("still disconnected"));
    voice.fail();
    await Promise.all([first, skipped, last]);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("d");
    expect(voice.sendVoiceJoin.mock.calls).toEqual([["d", "join"]]);
    expect(voice.sendVoiceLeave).toHaveBeenCalledOnce();
  });

  // Leaving first can end with the user in no channel at all; the log must not call that a switch.
  it("says it left first when the join after it fails", async () => {
    const voice = start();
    const switching = voice.joinVoice("b");
    await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
    vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus: 503, error: "offline" } as Awaited<ReturnType<typeof getVoiceToken>>);
    voice.fail();
    await switching;
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
    expect(voice.sendVoiceLeave.mock.calls).toEqual([["vc-old", "switch_fallback", "join-old"]]);
  });

  it("keeps the original call when the queued target denies entry", async () => {
    const voice = start();
    const first = voice.joinVoice("b");
    await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
    vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, httpStatus: 403, error: "denied" } as Awaited<ReturnType<typeof getVoiceToken>>);
    const last = voice.joinVoice("c");
    voice.fail();
    await Promise.all([first, last]);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-old");
    expect(voice.sendVoiceLeave).not.toHaveBeenCalled();
    expect(voice.sendVoiceJoin).not.toHaveBeenCalled();
  });

  it("does not resurrect a switch after an explicit leave", async () => {
    const voice = start();
    const first = voice.joinVoice("b");
    await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
    const last = voice.joinVoice("c");
    voice.leaveVoice();
    voice.fail();
    await Promise.all([first, last]);
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
    expect(voice.sendVoiceJoin).not.toHaveBeenCalled();
  });
});
