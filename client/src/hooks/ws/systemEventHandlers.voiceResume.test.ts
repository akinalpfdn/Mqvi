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

import { handleSystemEvent } from "./systemEventHandlers";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useDMStore } from "../../stores/dmStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useFriendStore } from "../../stores/friendStore";
import { useBlockStore } from "../../stores/blockStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const ready = { op: "ready", d: { session_id: "s", online_user_ids: [] }, seq: 1 } as unknown as WSMessage;

const sendVoiceJoin = vi.fn();
const leaveVoiceChannel = vi.fn();
const teardown = vi.fn();
const refreshVoiceToken = vi.fn();

beforeEach(() => {
  sendVoiceJoin.mockReset();
  leaveVoiceChannel.mockReset();
  teardown.mockReset();
  refreshVoiceToken.mockReset();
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
    leaveVoiceChannel,
    _teardownSession: teardown,
    refreshVoiceToken,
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
  it("should re-register the same channel once and keep the call when LiveKit is still up", async () => {
    await reconnect();

    expect(sendVoiceJoin.mock.calls).toEqual([["vc", "reassert"]]);
    expect(refreshVoiceToken).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().livekitToken).toBe("live");
    stillInTheCall();
  });

  it("should take a new token and re-register when LiveKit dropped too", async () => {
    useVoiceStore.setState({ livekitToken: null });
    refreshVoiceToken.mockResolvedValue({ token: "new", url: "wss://lk" });

    await reconnect();

    await vi.waitFor(() => expect(sendVoiceJoin.mock.calls).toEqual([["vc", "reassert"]]));
    expect(refreshVoiceToken).toHaveBeenCalledWith("vc");
    stillInTheCall();
  });

  it("should leave when LiveKit dropped and no new token can be had", async () => {
    useVoiceStore.setState({ livekitToken: null });
    refreshVoiceToken.mockResolvedValue(null);

    await reconnect();

    await vi.waitFor(() => expect(leaveVoiceChannel).toHaveBeenCalledTimes(1));
    expect(sendVoiceJoin).not.toHaveBeenCalled();
    // VOWN: given up for good, so the server is told — before, others saw the user until the sweep.
    expect(outbox.announceVoiceLeave).toHaveBeenCalledWith("vc");
  });

  it("should neither re-register nor leave when the user moved on while the token was fetched", async () => {
    useVoiceStore.setState({ livekitToken: null });
    let answer!: (token: unknown) => void;
    refreshVoiceToken.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    await reconnect();
    useVoiceStore.setState({ currentVoiceChannelId: "elsewhere" });
    answer(null);
    await Promise.resolve();
    await Promise.resolve();

    expect(sendVoiceJoin).not.toHaveBeenCalled();
    expect(leaveVoiceChannel).not.toHaveBeenCalled();
  });
});

describe("a websocket reconnect outside voice", () => {
  it("should not join voice", async () => {
    useVoiceStore.setState({ currentVoiceChannelId: null, currentVoiceServerId: null, livekitToken: null });

    await reconnect();

    expect(sendVoiceJoin).not.toHaveBeenCalled();
    expect(refreshVoiceToken).not.toHaveBeenCalled();
  });
});

describe("what ready says about voice", () => {
  it("should learn whether the server binds a call to the app that joined it", async () => {
    await handleSystemEvent(
      { op: "ready", d: { session_id: "s", online_user_ids: [], voice_ownership: true }, seq: 1 } as unknown as WSMessage,
      { sendVoiceJoin } as unknown as WSHandlerContext,
      () => {}
    );
    expect(useVoiceStore.getState().serverVoiceOwnership).toBe(true);

    await reconnect(); // a server that does not say so
    expect(useVoiceStore.getState().serverVoiceOwnership).toBe(false);
  });

  it("should send again a leave the dead socket may have swallowed", async () => {
    await reconnect();

    expect(outbox.replayVoiceLeave).toHaveBeenCalledTimes(1);
  });
});
