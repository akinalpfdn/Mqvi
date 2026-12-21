/**
 * A move on web and desktop used to end the call and join again: for the ~0.3 s the token took, the app
 * was out of voice, so the voice panel and the voice tab closed and came back (recorded 2026-12-11). The
 * move now fetches the target's token first and swaps the page's room under a call that stays on.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));
vi.mock("../../utils/sounds", () => ({ playJoinSound: vi.fn(), playLeaveSound: vi.fn(), closeAudioContext: vi.fn() }));
vi.mock("../../api/voice", () => ({
  getVoiceToken: vi.fn(async (_serverId: string, channelId: string) => ({
    success: true,
    data: { token: `tok-${channelId}`, url: "wss://lk", channel_id: channelId, e2ee_passphrase: `pass-${channelId}` },
  })),
}));
vi.mock("../../api/client", async () => ({
  ...(await vi.importActual<typeof import("../../api/client")>("../../api/client")),
  ensureFreshToken: vi.fn(async () => "access"),
}));
vi.mock("../../utils/devicePermissions", () => ({ ensureMicPermission: vi.fn(async () => true) }));
vi.mock("./p2pCallControl", () => ({ releaseCallReservation: vi.fn(async () => true), endP2PCallForVoice: vi.fn(async () => true) }));

import { switchVoiceChannel } from "./voiceSwitch";
import { followVoiceMove } from "./voiceMove";
import { getVoiceToken } from "../../api/voice";
import { useVoiceStore } from "../voiceStore";
import { useServerStore } from "../serverStore";
import { useUIStore } from "../uiStore";
import type { ServerListItem } from "../../types";

const disconnectForMove = vi.fn(async () => {});

function openVoiceTabs(): string[] {
  return Object.values(useUIStore.getState().panels).flatMap((panel) => panel.tabs.filter((t) => t.type === "voice").map((t) => t.channelId));
}

/** Every value the call's channel took while the move ran. */
function recordChannels(): (string | null)[] {
  const seen: (string | null)[] = [];
  useVoiceStore.subscribe((state) => seen.push(state.currentVoiceChannelId));
  return seen;
}

beforeEach(() => {
  vi.mocked(getVoiceToken).mockClear();
  disconnectForMove.mockClear();
  disconnectForMove.mockImplementation(async () => {});
  // Fixture: id and name are what the move reads.
  const servers = [{ id: "srv-voice", name: "Voice home", icon_url: null }] as unknown as ServerListItem[];
  useServerStore.setState({ servers, activeServerId: "srv-voice", activeServer: null });
  useVoiceStore.setState({
    currentVoiceChannelId: "vc-old",
    currentVoiceServerId: "srv-voice",
    livekitUrl: "wss://lk",
    livekitToken: "tok-vc-old",
    e2eePassphrase: "pass-vc-old",
    isMuted: true,
    isDeafened: true,
    isServerMuted: true,
    isServerDeafened: false,
    isStreaming: false,
    isNativeCapturing: false,
    voiceJoinId: "join-1",
    voiceJoinAcked: true,
    serverVoiceOwnership: true,
    watchingScreenShares: {},
    _wsSend: vi.fn(),
    _voiceRoomControl: { disconnectForMove },
  });
});

describe("a move on web and desktop", () => {
  it("should never read as out of voice while it moves", async () => {
    const seen = recordChannels();

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new"));
    expect(seen).not.toContain(null);
  });

  it("should disconnect the old room before the target's token is handed to it", async () => {
    let tokenWhenDisconnected: string | null = null;
    disconnectForMove.mockImplementation(async () => {
      tokenWhenDisconnected = useVoiceStore.getState().livekitToken;
    });

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.waitFor(() => expect(useVoiceStore.getState().livekitToken).toBe("tok-vc-new"));
    expect(tokenWhenDisconnected).toBe("tok-vc-old");
    expect(useVoiceStore.getState().e2eePassphrase).toBe("pass-vc-new");
  });

  it("should keep the call's mute, deafen, server mute and join id", async () => {
    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new"));
    const state = useVoiceStore.getState();
    expect([state.isMuted, state.isDeafened, state.isServerMuted]).toEqual([true, true, true]);
    expect([state.voiceJoinId, state.voiceJoinAcked]).toEqual(["join-1", true]);
  });

  it("should register the call in the target and open its tab", async () => {
    const sendJoin = vi.fn();

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, sendJoin);

    await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("vc-new"));
    expect(openVoiceTabs()).toContain("vc-new");
    expect(getVoiceToken).toHaveBeenCalledWith("srv-voice", "vc-new", expect.any(AbortSignal), undefined);
  });

  it("should end the desktop helper's share, which publishes into the old room", async () => {
    const stopGameCapture = vi.fn(async () => {});
    // Fixture: only the call the move makes.
    window.electronAPI = { stopGameCapture } as unknown as typeof window.electronAPI;
    useVoiceStore.setState({ isNativeCapturing: true });

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new"));
    expect(stopGameCapture).toHaveBeenCalled();
    expect(useVoiceStore.getState().isNativeCapturing).toBe(false);
    window.electronAPI = undefined;
  });

  it("should leave and join as before when the target's token cannot be had", async () => {
    vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, error: "offline", httpStatus: 503 } as Awaited<ReturnType<typeof getVoiceToken>>);
    const seen = recordChannels();

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc-new"));
    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(seen).toContain(null);
  });

  it("should not move a call the user left while the token was on its way", async () => {
    let answer: (value: Awaited<ReturnType<typeof getVoiceToken>>) => void = () => {};
    vi.mocked(getVoiceToken).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));

    followVoiceMove({ channelId: "vc-new", serverId: "srv-voice" }, vi.fn());
    await vi.waitFor(() => expect(getVoiceToken).toHaveBeenCalled());
    useVoiceStore.getState().leaveVoiceChannel();
    answer({ success: true, data: { token: "tok-vc-new", url: "wss://lk", channel_id: "vc-new" } } as Awaited<ReturnType<typeof getVoiceToken>>);
    await Promise.resolve();
    await Promise.resolve();

    expect(disconnectForMove).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
  });
});

it("keeps a phone conversation in focus when a moderator moves a minimized room", async () => {
  const previous = useUIStore.getState();
  useUIStore.setState({ ...useUIStore.getInitialState(), singleConversation: true });
  try {
    const ui = useUIStore.getState();
    ui.openTab("vc-old", "voice", "Before");
    ui.openTab("conversation", "dm", "Friend");
    followVoiceMove({ channelId: "vc-new", channelName: "After", serverId: "srv-voice" }, vi.fn());
    await vi.waitFor(() => expect(openVoiceTabs()).toContain("vc-new"));
    const panel = useUIStore.getState().panels[ui.activePanelId];
    expect(panel.tabs.find((tab) => tab.id === panel.activeTabId)?.channelId).toBe("conversation");
    expect(panel.tabs.find((tab) => tab.channelId === "vc-new")?.label).toBe("After");
  } finally {
    useUIStore.setState(previous);
  }
});

it("keeps the moderator target if the user tries a full channel while the move token is pending", async () => {
  let answer: (value: Awaited<ReturnType<typeof getVoiceToken>>) => void = () => {};
  vi.mocked(getVoiceToken).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
    .mockResolvedValueOnce({ success: false, error: "full", httpStatus: 400 } as Awaited<ReturnType<typeof getVoiceToken>>);
  const sendJoin = vi.fn();
  followVoiceMove({ channelId: "target" }, sendJoin);
  await vi.waitFor(() => expect(getVoiceToken).toHaveBeenCalledOnce());
  const next = switchVoiceChannel("full", vi.fn());
  answer({ success: true, data: { token: "target", url: "wss://lk", channel_id: "target" } } as Awaited<ReturnType<typeof getVoiceToken>>);
  expect(await next).toBe("kept");
  expect(sendJoin).toHaveBeenCalledWith("target");
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("target");
});

it("finishes the moderator move before a concurrent, refused user switch", async () => {
  let finish = () => {};
  disconnectForMove.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  const sendJoin = vi.fn();
  followVoiceMove({ channelId: "target" }, sendJoin);
  await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
  vi.mocked(getVoiceToken).mockResolvedValueOnce({ success: false, error: "full", httpStatus: 400 } as Awaited<ReturnType<typeof getVoiceToken>>);
  const next = switchVoiceChannel("full", vi.fn());
  finish();
  expect(await next).toBe("kept");
  expect(sendJoin).toHaveBeenCalledWith("target");
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("target");
});

it("resumes the same moved call when the first request spent the one-time grant", async () => {
  disconnectForMove.mockRejectedValueOnce(new Error("old room still active"));
  const sendJoin = vi.fn();
  followVoiceMove({ channelId: "target" }, sendJoin);
  await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("target"));
  expect(getVoiceToken).toHaveBeenCalledTimes(2);
  expect(getVoiceToken).toHaveBeenLastCalledWith("srv-voice", "target", expect.any(AbortSignal),
    { instance_id: expect.any(String), join_id: "join-1" });
});

it("does not resurrect a moderator move if disconnect fails after leaving", async () => {
  const sendJoin = vi.fn();
  disconnectForMove.mockImplementationOnce(async () => {
    useVoiceStore.getState().leaveVoiceChannel();
    throw new Error("retired room");
  });
  followVoiceMove({ channelId: "target" }, sendJoin);
  await vi.waitFor(() => expect(disconnectForMove).toHaveBeenCalledOnce());
  expect(getVoiceToken).toHaveBeenCalledOnce();
  expect(sendJoin).not.toHaveBeenCalled();
  expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull();
});

it("keeps the latest mute and deafen during a fallback join", async () => {
  useVoiceStore.setState({ _voiceRoomControl: null, isMuted: false, isDeafened: false });
  const sendJoin = vi.fn();
  followVoiceMove({ channelId: "target" }, sendJoin);
  useVoiceStore.setState({ isMuted: true, isDeafened: true });
  await vi.waitFor(() => expect(sendJoin).toHaveBeenCalledWith("target"));
  expect(useVoiceStore.getState()).toMatchObject({ isMuted: true, isDeafened: true });
});
