/**
 * A WebSocket reconnect must never end a call that is still running. LiveKit is its own connection:
 * a socket blip leaves the audio flowing, and the app only re-registers with the server so the orphan
 * sweep keeps its voice state. In April 2026 that re-register cut the app's own call (5bdbce16).
 * These pin what `ready` does with voice today.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
const outbox = vi.hoisted(() => ({ announceVoiceLeave: vi.fn(), replayVoiceLeave: vi.fn() }));
vi.mock("../../stores/shared/voiceLeaveOutbox", () => outbox);
const api = vi.hoisted(() => ({ getVoiceToken: vi.fn(), getVoiceSelf: vi.fn() }));
vi.mock("../../api/voice", async (importOriginal) => ({ ...(await importOriginal<object>()), ...api }));

import * as dmApi from "../../api/dm";
import { handleSystemEvent, stopPendingSendRecovery } from "./systemEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useDMStore } from "../../stores/dmStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useFriendStore } from "../../stores/friendStore";
import { useBlockStore } from "../../stores/blockStore";
import type { User, WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const ready = { op: "ready", d: { session_id: "s", online_user_ids: [], servers: [] }, seq: 1 } as unknown as WSMessage;

const sendVoiceJoin = vi.fn();
const leaveVoiceChannel = vi.fn();
const teardown = vi.fn();

beforeEach(() => {
  sendVoiceJoin.mockReset();
  leaveVoiceChannel.mockReset();
  teardown.mockReset();
  api.getVoiceToken.mockReset();
  api.getVoiceSelf.mockReset();
  outbox.announceVoiceLeave.mockReset();
  outbox.replayVoiceLeave.mockReset();
  // Everything else `ready` refreshes goes to the network; not under test here.
  useP2PCallStore.setState({ setSessionId: vi.fn(), resumeCallAfterReconnect: vi.fn() });
  useMemberStore.setState({ handleReady: vi.fn() });
  useMessageStore.setState({ retryFailedSends: vi.fn() });
  useDMStore.setState({ retryFailedSends: vi.fn(), fetchChannels: vi.fn(), fetchDMSettings: vi.fn() });
  useReadStateStore.setState({ fetchAllUnreadCounts: vi.fn() });
  useFriendStore.setState({ fetchFriends: vi.fn(), fetchRequests: vi.fn() });
  useBlockStore.setState({ fetchBlocked: vi.fn() });
  useAuthStore.setState({ isSessionConfirmed: true });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    livekitToken: "live",
    wasReplaced: false,
    voiceJoinId: "j1",
    voiceJoinAcked: true,
    leaveVoiceChannel,
    _teardownSession: teardown,
  });
});

// The re-register is a re-assert: it never takes the call from another app of the user (VOWN).
async function reconnect() {
  await handleSystemEvent(ready, { sendVoiceJoin } as unknown as WSHandlerContext, () => {});
}

function stillInTheCall() {
  const { currentVoiceChannelId, wasReplaced } = useVoiceStore.getState();
  expect(currentVoiceChannelId).toBe("vc");
  expect(wasReplaced).toBe(false);
  expect(leaveVoiceChannel).not.toHaveBeenCalled();
  expect(teardown).not.toHaveBeenCalled();
}

describe("a websocket reconnect while in voice", () => {
  it("should re-register the same channel once and keep the call", async () => {
    await reconnect();

    expect(sendVoiceJoin.mock.calls).toEqual([["vc", "reassert"]]);
    expect(useVoiceStore.getState().livekitToken).toBe("live");
    stillInTheCall();
  });

  // The server answers the re-assert. Fetching a token here connected the room before anyone asked
  // whose the call was — another device that had taken it over was cut off by the duplicate identity.
  it("should neither fetch a token nor ask anything before the server answers", async () => {
    await reconnect();

    expect(api.getVoiceToken).not.toHaveBeenCalled();
    expect(api.getVoiceSelf).not.toHaveBeenCalled();
    expect(outbox.announceVoiceLeave).not.toHaveBeenCalled();
  });

  // A join sent into the socket that died never arrived: re-sent as a re-assert it was refused while
  // another device held the call, and the call the user just made closed.
  it("should send the join again while the server has not acknowledged it", async () => {
    useVoiceStore.setState({ voiceJoinAcked: false });

    await reconnect();

    expect(sendVoiceJoin.mock.calls).toEqual([["vc", "join"]]);
    stillInTheCall();
  });

  it("should re-register nothing when the app is not in voice", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, livekitToken: null });

    await reconnect();

    expect(sendVoiceJoin).not.toHaveBeenCalled();
  });
});

describe("DM list recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.setState({ user: { id: "alice" } as User });
    useDMStore.setState({ fetchChannels: useDMStore.getInitialState().fetchChannels });
    return () => {
      stopPendingSendRecovery();
      useDMStore.setState(useDMStore.getInitialState());
      useAuthStore.setState({ user: null });
      vi.restoreAllMocks();
      vi.useRealTimers();
    };
  });

  it.each(["list", "history"])("aborts a stalled %s request and reports a retryable timeout", async (kind) => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    try {
      const pending = kind === "list" ? dmApi.listDMChannels() : dmApi.getDMMessages("dm");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({ success: false, httpStatus: 408 });
      expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["list", "history"])("aborts a %s request as soon as its caller gives it up", async (kind) => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    try {
      const superseded = new AbortController();
      const pending = kind === "list" ? dmApi.listDMChannels(superseded.signal)
        : dmApi.getDMMessages("dm", undefined, 50, superseded.signal);
      superseded.abort();
      expect(await pending).toMatchObject({ success: false });
      expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("replays only after a successful retry on the same connection", async () => {
    const list = vi.spyOn(dmApi, "listDMChannels")
      .mockResolvedValueOnce({ success: false, httpStatus: 503 })
      .mockResolvedValue({ success: true, data: [] });
    await reconnect();
    await vi.advanceTimersByTimeAsync(999);
    expect(list).toHaveBeenCalledOnce();
    expect(useDMStore.getState().policyPending).toBe(true);
    expect(useDMStore.getState().retryFailedSends).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(2);
    expect(useDMStore.getState().policyPending).toBe(false);
    expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledOnce();
    expect(useMessageStore.getState().retryFailedSends).toHaveBeenCalledOnce();
  });

  it("bounds the retries and resumes once after a manual refresh", async () => {
    const list = vi.spyOn(dmApi, "listDMChannels").mockResolvedValue({ success: false, httpStatus: 0 });
    await reconnect();
    for (const delay of [1000, 3000, 10000, 30000]) await vi.advanceTimersByTimeAsync(delay);
    await vi.advanceTimersByTimeAsync(60000);
    expect(list).toHaveBeenCalledTimes(5);
    expect(useDMStore.getState().retryFailedSends).not.toHaveBeenCalled();
    list.mockResolvedValue({ success: true, data: [] });
    await useDMStore.getState().fetchChannels();
    await useDMStore.getState().fetchChannels();
    expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledOnce();
  });

  it.each(["signout", "socket", "manual", "permanent"])("cancels automatic attempts on %s", async (reason) => {
    const list = vi.spyOn(dmApi, "listDMChannels")
      .mockResolvedValueOnce({ success: false, httpStatus: reason === "permanent" ? 403 : 500 })
      .mockResolvedValue({ success: true, data: [] });
    await reconnect();
    await vi.advanceTimersByTimeAsync(200);
    if (reason === "signout") useAuthStore.setState({ user: null });
    if (reason === "socket") stopPendingSendRecovery();
    if (reason === "manual") await useDMStore.getState().fetchChannels();
    await vi.advanceTimersByTimeAsync(60000);
    expect(list).toHaveBeenCalledTimes(reason === "manual" ? 2 : 1);
    expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledTimes(reason === "manual" ? 1 : 0);
  });
});

describe("reconnecting an offline account", () => {
  it("waits for the current DM list and skips replay on failure", async () => {
    const previous = useAuthStore.getState();
    useAuthStore.setState({ user: { id: "alice" } as User });
    try {
      useDMStore.setState({ fetchChannels: async () => {
        useDMStore.setState({ isLoading: true });
      } });
      await reconnect();
      expect(useDMStore.getState().retryFailedSends).not.toHaveBeenCalled();
      useDMStore.setState({ isLoading: false, listFailed: true });
      expect(useDMStore.getState().retryFailedSends).not.toHaveBeenCalled();
      await reconnect();
      useDMStore.setState({ isLoading: false, listFailed: false });
      expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledOnce();
    } finally {
      useDMStore.setState({ isLoading: false, listFailed: false });
      useAuthStore.setState(previous);
    }
  });

  it("recovers from a transient confirmation failure without another ready", async () => {
    vi.useFakeTimers();
    const previous = useAuthStore.getState();
    const initialize = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      useAuthStore.setState({ isSessionConfirmed: true });
    });
    try {
      useAuthStore.setState({ user: { id: "alice" } as User, isSessionConfirmed: false, initialize });
      await reconnect();
      expect(useMessageStore.getState().retryFailedSends).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60000);
      expect(initialize).toHaveBeenCalledTimes(2);
      expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledOnce();
      expect(useMessageStore.getState().retryFailedSends).toHaveBeenCalledOnce();
    } finally {
      useAuthStore.setState(previous);
      vi.useRealTimers();
    }
  });

  it.each(["alice", "bob"])("checks the queue owner after confirming %s", async (id) => {
    const previous = useAuthStore.getState();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    try {
      useAuthStore.setState({ user: { id: "alice" } as User, isSessionConfirmed: false, initialize: () => pending });
      await reconnect();
      expect(useMessageStore.getState().retryFailedSends).not.toHaveBeenCalled();
      expect(useDMStore.getState().retryFailedSends).not.toHaveBeenCalled();
      useAuthStore.setState({ user: { id } as User, isSessionConfirmed: true });
      finish();
      await pending;
      expect(useMessageStore.getState().retryFailedSends).toHaveBeenCalledTimes(id === "alice" ? 1 : 0);
      expect(useDMStore.getState().retryFailedSends).toHaveBeenCalledTimes(id === "alice" ? 1 : 0);
    } finally {
      useAuthStore.setState(previous);
    }
  });
});

it("refreshes a mounted chat only on the matching voice acknowledgement", async () => {
  const { handleVoiceEvent } = await import("./voiceEventHandlers");
  const { useVoiceMessageStore } = await import("../../stores/voiceMessageStore");
  const load = vi.fn(async () => true);
  useVoiceMessageStore.setState({ sessions: { vc: { identity: new AbortController(), before: "", interactive: true, canManage: false } }, load });
  const ack = (join_id: string) => handleVoiceEvent({
    op: "voice_joined", d: { join_id, channel_id: "vc" }, seq: 2,
  } as WSMessage, {} as WSHandlerContext);
  try {
    await ack("stale");
    expect(load).not.toHaveBeenCalled();
    await ack("j1");
    expect(load).toHaveBeenCalledWith("vc");
    stillInTheCall();
  } finally {
    useVoiceMessageStore.setState(useVoiceMessageStore.getInitialState());
  }
});
