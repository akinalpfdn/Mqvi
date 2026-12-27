/**
 * What the app does when LiveKit drops it while the store still says it is in voice. A network drop
 * is healed by rejoining the same channel; a removal is not (November 2026); the app's own
 * disconnects and a takeover by another device are left alone. Voice has been stable since the
 * April 2026 regression; these pin today's decisions so the voice-ownership work cannot change them
 * unseen.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { DisconnectReason } from "livekit-client";

const h = vi.hoisted(() => ({
  room: {} as { onConnected?: () => void; onDisconnected?: (reason?: number) => void },
  nativeVoice: false,
  nativeDropped: null as ((error: string) => void) | null,
  nativeVoiceConnect: vi.fn(),
  getCallToken: vi.fn(),
  getVoiceStates: vi.fn(),
  getVoiceSelf: vi.fn(),
  leaveVoiceSession: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock("@livekit/components-react", () => ({
  LiveKitRoom: (props: { onConnected?: () => void; onDisconnected?: (r?: number) => void; children?: React.ReactNode }) => {
    h.room.onConnected = props.onConnected;
    h.room.onDisconnected = props.onDisconnected;
    return props.children ?? null;
  },
  RoomAudioRenderer: () => null,
}));
vi.mock("./RoomMedia", () => ({ default: () => null }));
vi.mock("./VoiceStateManager", () => ({ default: () => null }));
vi.mock("./VoiceRoomControlBridge", () => ({ default: () => null }));
vi.mock("./NativeVoiceStateSync", () => ({ default: () => null }));
vi.mock("./PhoneScreenShareSync", () => ({ default: () => null }));
vi.mock("../../utils/nativePlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/nativePlugins")>()),
  NativeVoice: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    getCameraState: vi.fn(async () => ({})),
  },
  usesNativeVoice: () => h.nativeVoice,
  nativeVoiceConnect: h.nativeVoiceConnect,
  onNativeVoiceActiveSpeakers: vi.fn(async () => () => {}),
  onNativeVoiceDisconnected: vi.fn(async (handler: (error: string) => void) => {
    h.nativeDropped = handler;
    return () => {};
  }),
}));
vi.mock("../../api/voice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/voice")>()),
  getCallToken: h.getCallToken,
  getVoiceStates: h.getVoiceStates,
  getVoiceSelf: h.getVoiceSelf,
  leaveVoiceSession: h.leaveVoiceSession,
}));
vi.mock("../../stores/toastStore", () => ({
  useToastStore: { getState: () => ({ addToast: h.addToast }) },
}));
vi.mock("../../utils/voiceConnectWatch", () => ({
  VOICE_CONNECT_FAILURE: "voice_connect_failure",
  watchVoiceConnect: () => ({ connected: () => {}, cancel: () => {} }),
}));
vi.mock("../../errorReporting", () => ({ errorReporting: { reportFailure: vi.fn() } }));
vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import VoiceProvider from "./VoiceProvider";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import type { User, P2PCall } from "../../types";

const ME = "me";
const wsSend = vi.fn();
const leaveVoiceChannel = vi.fn();
const handleForceDisconnect = vi.fn();
const handleAFKKick = vi.fn();
// The rejoin's token is fetched apart from connecting with it (the server is asked meanwhile).
const fetchVoiceToken = vi.fn();

beforeEach(() => {
  useVoiceStore.setState({ voiceTarget: null });
  h.nativeVoice = false;
  h.nativeDropped = null;
  h.nativeVoiceConnect.mockReset().mockResolvedValue(true);
  h.getVoiceStates.mockReset();
  h.getVoiceSelf.mockReset();
  h.leaveVoiceSession.mockReset().mockResolvedValue({ success: true, data: { left: true }, httpStatus: 200 });
  h.addToast.mockReset();
  wsSend.mockReset();
  leaveVoiceChannel.mockReset();
  handleForceDisconnect.mockReset();
  handleAFKKick.mockReset();
  fetchVoiceToken.mockReset().mockResolvedValue({ token: { token: "new", url: "wss://lk", move_key: "user-move-key" } });
  // Fixture: the drop decision reads only the id.
  useAuthStore.setState({ user: { id: ME } as unknown as User });
  useVoiceStore.setState({
    livekitUrl: "wss://lk",
    livekitToken: "live",
    voiceRoomName: null,
    e2eePassphrase: null,
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    wasReplaced: false,
    voiceReconnectingSince: null,
    serverVoiceOwnership: false,
    _wsSend: wsSend,
    leaveVoiceChannel,
    handleForceDisconnect,
    handleAFKKick,
    fetchVoiceToken,
  });
});

/** The server's voice states: where it has this user now, or nowhere. */
function serverHasMeIn(channelId: string | null) {
  const states = channelId ? [{ user_id: ME, channel_id: channelId }] : [];
  h.getVoiceStates.mockResolvedValue({ success: true, data: states });
}

function rejoinsSent() {
  return wsSend.mock.calls.filter(([op]) => op === "voice_join").map(([, d]) => (d as { channel_id: string }).channel_id);
}

function stillInTheCall() {
  expect(useVoiceStore.getState().currentVoiceChannelId).toBe("vc");
  expect(leaveVoiceChannel).not.toHaveBeenCalled();
  expect(handleForceDisconnect).not.toHaveBeenCalled();
  expect(h.addToast).not.toHaveBeenCalled();
}

describe("a LiveKit drop while in voice (web)", () => {
  it.each([
    ["a duplicate identity (the SDK's own reconnect)", DisconnectReason.DUPLICATE_IDENTITY],
    ["a server shutdown", DisconnectReason.SERVER_SHUTDOWN],
    ["an unknown reason", DisconnectReason.UNKNOWN_REASON],
    ["no reason", undefined],
  ])("should rejoin the same channel after %s and stay in the call", async (_, reason) => {
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(reason));

    await vi.waitFor(() => expect(rejoinsSent()).toEqual(["vc"]));
    expect(h.getVoiceStates).not.toHaveBeenCalled();
    stillInTheCall();
  });

  it("should rejoin after a removal while the server still has the user in this channel", async () => {
    serverHasMeIn("vc");
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.PARTICIPANT_REMOVED));

    await vi.waitFor(() => expect(rejoinsSent()).toEqual(["vc"]));
    stillInTheCall();
  });

  it("should drop after a removal when the server has the user nowhere", async () => {
    serverHasMeIn(null);
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.PARTICIPANT_REMOVED));

    await vi.waitFor(() => expect(handleForceDisconnect).toHaveBeenCalledTimes(1));
    expect(rejoinsSent()).toEqual([]);
  });

  it("should leave its own disconnect alone", async () => {
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.CLIENT_INITIATED));
    await Promise.resolve();

    expect(rejoinsSent()).toEqual([]);
    stillInTheCall();
  });

  it("should not rejoin a call another device took over", async () => {
    useVoiceStore.setState({ wasReplaced: true });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.DUPLICATE_IDENTITY));
    await Promise.resolve();

    expect(rejoinsSent()).toEqual([]);
    expect(useVoiceStore.getState().wasReplaced).toBe(false);
  });

  it("should give up with a notice when the new token is refused", async () => {
    fetchVoiceToken.mockResolvedValue({ failure: "refused" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(leaveVoiceChannel).toHaveBeenCalledTimes(1));
    expect(h.addToast).toHaveBeenCalledTimes(1);
    expect(rejoinsSent()).toEqual([]);
  });
});

describe("repeated drops (web)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function dropAndRejoin() {
    act(() => h.room.onDisconnected?.(undefined));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  // #54: the rejoin budget used to never refill in the same channel, so the third drop was final.
  it("should keep rejoining drops a minute apart", async () => {
    render(<VoiceProvider>{null}</VoiceProvider>);

    for (let drop = 1; drop <= 3; drop++) {
      await dropAndRejoin();
      expect(rejoinsSent()).toHaveLength(drop);
      act(() => h.room.onConnected?.());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
    }
    stillInTheCall();
  });

  it("keeps two network rejoins after the server changes the room, without allowing an endless loop", async () => {
    useVoiceStore.setState({ voiceRoomName: "room1" });
    fetchVoiceToken.mockResolvedValue({ token: { token: "new", url: "wss://lk", room_name: "room2" } });
    render(<VoiceProvider>{null}</VoiceProvider>);
    for (let i = 0; i < 3; i++) {
      await dropAndRejoin();
      act(() => h.room.onConnected?.());
    }
    expect(rejoinsSent()).toHaveLength(3);
    stillInTheCall();
    await dropAndRejoin();
    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
  });

  it("should stop a connect-and-drop loop at the third quick drop", async () => {
    render(<VoiceProvider>{null}</VoiceProvider>);

    for (let drop = 1; drop <= 2; drop++) {
      await dropAndRejoin();
      act(() => h.room.onConnected?.());
    }
    await dropAndRejoin();

    expect(rejoinsSent()).toHaveLength(2);
    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
  });
});

describe("a native voice drop while in voice (iOS)", () => {
  it("should reconnect natively and re-register while the server still has the user here", async () => {
    h.nativeVoice = true;
    serverHasMeIn("vc");
    render(<VoiceProvider>{null}</VoiceProvider>);
    await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());

    act(() => h.nativeDropped?.("network"));

    await vi.waitFor(() => expect(rejoinsSent()).toEqual(["vc"]));
    expect(h.nativeVoiceConnect).toHaveBeenCalledWith("wss://lk", "new", expect.any(Boolean), expect.any(Boolean), null, "user-move-key");
    stillInTheCall();
  });

  // A switch or a move replaced the rejoin's connect: ending the call then ended the one that replaced it.
  it("should leave a rejoin replaced meanwhile to what replaced it", async () => {
    h.nativeVoice = true;
    serverHasMeIn("vc");
    h.nativeVoiceConnect.mockRejectedValueOnce(Object.assign(new Error("Replaced while connecting"), { code: "replaced" }));
    render(<VoiceProvider>{null}</VoiceProvider>);
    await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());

    act(() => h.nativeDropped?.("network"));

    await vi.waitFor(() => expect(h.nativeVoiceConnect).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rejoinsSent()).toEqual([]);
    stillInTheCall();
    expect(h.leaveVoiceSession).not.toHaveBeenCalled();
  });
});

// Against a server that binds a call to the app that joined it (VOWN). Before, a second device of the
// user connecting under the same identity was rejoined blindly — taking the call straight back — and
// a call given up after a drop was never announced, so the user stayed in the channel for everyone.
describe("a drop against a server that says whose the call is", () => {
  const joinVoiceChannel = vi.fn();

  beforeEach(() => {
    joinVoiceChannel.mockReset().mockResolvedValue({ token: "t", url: "wss://lk", channel_id: "target" });
    useVoiceStore.setState({ serverVoiceOwnership: true, joinVoiceChannel, voiceJoinAcked: true });
  });

  function serverSays(answer: object) {
    h.getVoiceSelf.mockResolvedValue({ success: true, data: answer });
  }

  function leavesSent() {
    return wsSend.mock.calls.filter(([op]) => op === "voice_leave");
  }

  const afk = { channel_id: "vc", channel_name: "Lobby", server_name: "Community", join_id: "old" };

  it.each([false, true])("checks ownership again across the window boundary (native %s)", async (native) => {
    vi.useFakeTimers();
    try {
      h.nativeVoice = native;
      useVoiceStore.setState({ voiceJoinId: "old", voiceReconnectingSince: Date.now() - 89_000 });
      serverSays({ owner: "this", channel_id: "vc" });
      fetchVoiceToken.mockResolvedValueOnce({ failure: "transient" });
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => {
        if (native) h.nativeDropped?.("network"); else h.room.onDisconnected?.();
        await vi.advanceTimersByTimeAsync(1_010);
      });
      expect(h.getVoiceSelf).toHaveBeenCalledTimes(2);
      expect(fetchVoiceToken).toHaveBeenCalledTimes(2);
      expect(rejoinsSent()).toEqual(["vc"]);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a permitted plain drop after a restart and token backoff", async () => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({ voiceJoinId: "old" });
      serverSays({ owner: "none" });
      fetchVoiceToken.mockResolvedValueOnce({ failure: "transient" });
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => {
        h.room.onDisconnected?.();
        await vi.advanceTimersByTimeAsync(2_100);
      });
      expect(h.getVoiceSelf).toHaveBeenCalledTimes(2);
      expect(rejoinsSent()).toEqual(["vc"]);
      expect(leavesSent()).toEqual([]);
      stillInTheCall();
    } finally { vi.useRealTimers(); }
  });

  it("does not treat an unknown native disconnect as a plain network drop", async () => {
    h.nativeVoice = true;
    useVoiceStore.setState({ voiceJoinId: "old" });
    serverSays({ owner: "none" });
    render(<VoiceProvider>{null}</VoiceProvider>);
    await act(async () => { h.nativeDropped?.("network"); });
    expect(handleForceDisconnect).toHaveBeenCalledOnce();
    expect(rejoinsSent()).toEqual([]);
  });

  it.each([false, true])("keeps a slow token until a fresh answer arrives (lookup lost %s)", async (lost) => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({ voiceJoinId: "old" });
      h.getVoiceSelf.mockResolvedValueOnce({ success: true, data: { owner: "none" } });
      if (lost) h.getVoiceSelf.mockResolvedValueOnce({ success: false, httpStatus: 503 })
        .mockResolvedValueOnce({ success: false, httpStatus: 429 });
      serverSays({ owner: "none" });
      fetchVoiceToken.mockImplementationOnce(() => new Promise((resolve) => {
        setTimeout(() => resolve({ token: { token: "late", url: "wss://lk" } }), 2_100);
      }));
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => {
        h.room.onDisconnected?.();
        await vi.advanceTimersByTimeAsync(4_200);
      });
      stillInTheCall();
      if (lost) {
        expect(rejoinsSent()).toEqual([]);
        await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      }
      expect(rejoinsSent()).toEqual(["vc"]);
      expect(fetchVoiceToken).toHaveBeenCalledOnce();
      expect(leavesSent()).toEqual([]);
      stillInTheCall();
    } finally { vi.useRealTimers(); }
  });

  it.each(["same", "other", "afk", "new join", "expired", "denied"])(
    "rechecks ownership after transient failures without losing a recovered token (%s)", async (result) => {
      vi.useFakeTimers();
      try {
        h.nativeVoice = result === "same";
        useVoiceStore.setState({ voiceJoinId: "old",
          voiceReconnectingSince: result === "expired" ? Date.now() - 84_000 : null });
        fetchVoiceToken.mockResolvedValueOnce({ failure: "transient" });
        h.getVoiceSelf.mockResolvedValueOnce({ success: true, data: { owner: "this", channel_id: "vc" } })
          .mockResolvedValueOnce({ success: false, httpStatus: 0 })
          .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
        if (result === "denied") h.getVoiceSelf.mockResolvedValue({ success: false, httpStatus: 403 });
        else if (result === "expired") h.getVoiceSelf.mockResolvedValue({ success: false, httpStatus: 503 });
        else if (result === "afk") serverSays({ owner: "none", ended: "removed", afk });
        else serverSays({ owner: result === "other" ? "other" : "this", channel_id: "vc" });
        render(<VoiceProvider>{null}</VoiceProvider>);
        await act(async () => {
          if (h.nativeVoice) h.nativeDropped?.("network"); else h.room.onDisconnected?.();
          await vi.advanceTimersByTimeAsync(4_100);
        });
        stillInTheCall();
        expect(rejoinsSent()).toEqual([]);
        await act(async () => {
          if (result === "new join") useVoiceStore.setState({ voiceJoinId: "next" });
          await vi.advanceTimersByTimeAsync(8_000);
        });
        expect(fetchVoiceToken).toHaveBeenCalledTimes(2);
        expect(rejoinsSent()).toEqual(result === "same" ? ["vc"] : []);
        if (result === "other") expect(useVoiceStore.getState().wasReplaced).toBe(true);
        if (result === "afk") expect(handleAFKKick).toHaveBeenCalledWith("Lobby", "Community");
        if (result === "expired" || result === "denied") expect(leaveVoiceChannel).toHaveBeenCalledOnce();
        else expect(leavesSent()).toEqual([]);
        if (result === "new join") expect(h.getVoiceSelf).toHaveBeenCalledTimes(3);
      } finally { vi.useRealTimers(); }
    }
  );

  it("does not use a fast token after an explicit ownership denial", async () => {
    useVoiceStore.setState({ voiceJoinId: "old" });
    h.getVoiceSelf.mockResolvedValue({ success: false, httpStatus: 403 });
    render(<VoiceProvider>{null}</VoiceProvider>);
    await act(async () => { h.room.onDisconnected?.(); });
    expect(handleForceDisconnect).toHaveBeenCalledOnce();
    expect(rejoinsSent()).toEqual([]);
  });

  it("discards credentials obtained after another device took over during backoff", async () => {
    vi.useFakeTimers();
    try {
      useVoiceStore.setState({ voiceJoinId: "old" });
      h.getVoiceSelf.mockResolvedValueOnce({ success: true, data: { owner: "this", channel_id: "vc" } });
      serverSays({ owner: "other", channel_id: "vc" });
      fetchVoiceToken.mockResolvedValueOnce({ failure: "transient" });
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => {
        h.room.onDisconnected?.();
        await vi.advanceTimersByTimeAsync(2_001);
      });
      expect(useVoiceStore.getState().wasReplaced).toBe(true);
      expect(rejoinsSent()).toEqual([]);
      expect(leavesSent()).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  describe("wake after the SDK used the whole reconnect window", () => {
    beforeEach(() => {
      useVoiceStore.setState({ voiceJoinId: "old", voiceReconnectingSince: Date.now() - 120_000 });
    });

    it.each([false, true])("makes one attempt for a confirmed join (native %s)", async (native) => {
      h.nativeVoice = native;
      serverSays(native ? { owner: "none", ended: "reaped" } : { owner: "this", channel_id: "vc" });
      render(<VoiceProvider>{null}</VoiceProvider>);
      if (native) await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());
      await act(async () => { if (native) h.nativeDropped?.("network"); else h.room.onDisconnected?.(); });
      expect(fetchVoiceToken).toHaveBeenCalledTimes(1);
      expect(rejoinsSent()).toEqual(["vc"]);
      stillInTheCall();
    });

    it.each([{ owner: "none" }, { owner: "none", ended: "removed", afk },
      { owner: "other", channel_id: "vc" }, { owner: "none", ended: "left" }, null])(
      "does not request a late token without confirmation (%j)", async (answer) => {
        if (answer) serverSays(answer);
        else h.getVoiceSelf.mockRejectedValue(new Error("offline"));
        render(<VoiceProvider>{null}</VoiceProvider>);
        await act(async () => { h.room.onDisconnected?.(); });
        expect(fetchVoiceToken).not.toHaveBeenCalled();
        expect(rejoinsSent()).toEqual([]);
        if (answer?.afk) expect(handleAFKKick).toHaveBeenCalledOnce();
      });

    describe("the network is still waking up", () => {
      beforeEach(() => { vi.useFakeTimers(); });
      afterEach(() => { vi.useRealTimers(); });

      async function wake() {
        render(<VoiceProvider>{null}</VoiceProvider>);
        await act(async () => {
          if (h.nativeVoice) h.nativeDropped?.("network");
          else h.room.onDisconnected?.();
        });
        expect(h.getVoiceSelf).toHaveBeenCalledOnce();
        expect(fetchVoiceToken).not.toHaveBeenCalled();
      }

      it.each([false, true])("rechecks the same join once before requesting a token (native %s)", async (native) => {
        h.nativeVoice = native;
        h.getVoiceSelf.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
        serverSays({ owner: "this", channel_id: "vc" });
        await wake();
        stillInTheCall();
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
        expect(h.getVoiceSelf).toHaveBeenCalledTimes(2);
        expect(h.getVoiceSelf).toHaveBeenLastCalledWith(expect.any(String), "old");
        expect(fetchVoiceToken).toHaveBeenCalledOnce();
        expect(rejoinsSent()).toEqual(["vc"]);
        stillInTheCall();
      });

      it.each([[503, 2], [0, 2], [403, 1]])("bounds ownership checks on status %s", async (status, count) => {
        h.nativeVoice = true;
        h.getVoiceSelf.mockResolvedValue({ success: false, httpStatus: status });
        await wake();
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(h.getVoiceSelf).toHaveBeenCalledTimes(count);
        expect(h.getVoiceStates).not.toHaveBeenCalled();
        expect(fetchVoiceToken).not.toHaveBeenCalled();
        expect(leaveVoiceChannel).toHaveBeenCalledOnce();
      });

      it("honours an AFK response when the network returns", async () => {
        h.getVoiceSelf.mockResolvedValueOnce({ success: false, httpStatus: 503 });
        serverSays({ owner: "none", ended: "removed", afk });
        await wake();
        await act(async () => { window.dispatchEvent(new Event("online")); });
        expect(handleAFKKick).toHaveBeenCalledOnce();
        expect(fetchVoiceToken).not.toHaveBeenCalled();
      });

      it("cancels the retry after a fresh join in the same channel", async () => {
        h.getVoiceSelf.mockResolvedValueOnce({ success: false, httpStatus: 0 });
        serverSays({ owner: "this", channel_id: "vc" });
        await wake();
        await act(async () => {
          useVoiceStore.setState({ voiceJoinId: "next" });
          await vi.advanceTimersByTimeAsync(2000);
        });
        expect(h.getVoiceSelf).toHaveBeenCalledOnce();
        expect(fetchVoiceToken).not.toHaveBeenCalled();
        stillInTheCall();
      });
    });

    it.each(["refused", "transient"])("does not restart the retry window on %s", async (failure) => {
      serverSays({ owner: "this", channel_id: "vc" });
      fetchVoiceToken.mockResolvedValue({ failure });
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => { h.room.onDisconnected?.(); });
      expect(fetchVoiceToken).toHaveBeenCalledOnce();
      expect(leaveVoiceChannel).toHaveBeenCalledOnce();
    });

    it("aborts a stalled recovery without spending a second window", async () => {
      vi.useFakeTimers();
      try {
        serverSays({ owner: "this", channel_id: "vc" });
        fetchVoiceToken.mockReturnValue(new Promise(() => {}));
        render(<VoiceProvider>{null}</VoiceProvider>);
        await act(async () => {
          h.room.onDisconnected?.();
          await vi.advanceTimersByTimeAsync(10_000);
        });
        expect(fetchVoiceToken).toHaveBeenCalledOnce();
        expect(fetchVoiceToken.mock.calls[0][2].aborted).toBe(true);
        expect(leaveVoiceChannel).toHaveBeenCalledOnce();
        expect(rejoinsSent()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores a late token if another join took over", async () => {
      serverSays({ owner: "this", channel_id: "vc" });
      let finish!: (response: object) => void;
      fetchVoiceToken.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      render(<VoiceProvider>{null}</VoiceProvider>);
      await act(async () => { h.room.onDisconnected?.(); });
      expect(fetchVoiceToken).toHaveBeenCalledOnce();
      await act(async () => {
        useVoiceStore.setState({ voiceJoinId: "next", livekitToken: "next-token" });
        finish({ token: { token: "old-token", url: "wss://lk" } });
      });
      expect(useVoiceStore.getState().livekitToken).toBe("next-token");
      expect(rejoinsSent()).toEqual([]);
      stillInTheCall();
    });
  });

  it.each([false, true])("shows the AFK notice when self returns first (native %s)", async (native) => {
    h.nativeVoice = native;
    useVoiceStore.setState({ voiceJoinId: "old" });
    serverSays({ owner: "none", ended: "removed", afk });
    render(<VoiceProvider>{null}</VoiceProvider>);
    if (native) await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());
    act(() => native ? h.nativeDropped?.("network") : h.room.onDisconnected?.(undefined));
    await vi.waitFor(() => expect(handleAFKKick).toHaveBeenCalledWith("Lobby", "Community"));
    expect(handleForceDisconnect).not.toHaveBeenCalled();
    expect(rejoinsSent()).toEqual([]);
  });

  it.each([false, true])("ignores a late AFK response after joining the same channel again (native %s)", async (native) => {
    h.nativeVoice = native;
    useVoiceStore.setState({ voiceJoinId: "old" });
    let finish!: (answer: object) => void;
    h.getVoiceSelf.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<VoiceProvider>{null}</VoiceProvider>);
    if (native) await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());
    act(() => native ? h.nativeDropped?.("network") : h.room.onDisconnected?.(undefined));
    expect(h.getVoiceSelf).toHaveBeenCalledWith(expect.any(String), "old");
    await act(async () => {
      useVoiceStore.setState({ voiceJoinId: "next", livekitToken: "next-token" });
      finish({ success: true, data: { owner: "none", ended: "removed", afk } });
    });
    stillInTheCall();
    expect(handleAFKKick).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().livekitToken).toBe("next-token");
    expect(rejoinsSent()).toEqual([]);
  });

  it.each([true, false])("ignores a late native connect result after a new join (success %s)", async (success) => {
    h.nativeVoice = true;
    serverSays({ owner: "this", channel_id: "vc" });
    useVoiceStore.setState({ voiceJoinId: "old" });
    let finish!: (ok: boolean) => void;
    h.nativeVoiceConnect.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<VoiceProvider>{null}</VoiceProvider>);
    await vi.waitFor(() => expect(h.nativeDropped).not.toBeNull());
    act(() => h.nativeDropped?.("network"));
    await vi.waitFor(() => expect(h.nativeVoiceConnect).toHaveBeenCalled());
    await act(async () => {
      useVoiceStore.setState({ voiceJoinId: "next", livekitToken: "next-token" });
      finish(success);
    });
    stillInTheCall();
    expect(rejoinsSent()).toEqual([]);
    expect(leavesSent()).toEqual([]);
  });

  // Mute and the call's join id go with it: a re-assert whose join never arrived is applied as the join.
  it("should re-register a rejoin as a re-assert of this call", async () => {
    serverSays({ owner: "this", channel_id: "vc" });
    useVoiceStore.setState({ voiceJoinId: "j1", isMuted: true });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(wsSend).toHaveBeenCalledWith("voice_join", {
      channel_id: "vc", is_muted: true, is_deafened: false, intent: "reassert", join_id: "j1",
    }));
    // Asked about this call: one another device took over is answered as that device's.
    expect(h.getVoiceSelf).toHaveBeenCalledWith(expect.any(String), "j1");
    expect(useVoiceStore.getState().livekitToken).toBe("new");
  });

  // A phone waking after the PC took its call reads its own drop as a network one. Reconnecting
  // blindly cut the PC off for a moment; it now asks first and never connects.
  it("should never connect after a plain drop when another device holds the call", async () => {
    serverSays({ owner: "other", channel_id: "vc" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(useVoiceStore.getState().wasReplaced).toBe(true));
    expect(useVoiceStore.getState().livekitToken).not.toBe("new");
    expect(rejoinsSent()).toEqual([]);
  });

  it("should ask and fetch the token at once", async () => {
    h.getVoiceSelf.mockReturnValue(new Promise(() => {}));
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(fetchVoiceToken).toHaveBeenCalledWith("vc", undefined, expect.any(AbortSignal)));
    expect(h.getVoiceSelf).toHaveBeenCalledTimes(1);
    expect(useVoiceStore.getState().livekitToken).toBe("live");
  });

  // A restart forgets every call; a plain drop it cannot account for is rejoined, as before.
  it("should rejoin a plain drop the server cannot account for", async () => {
    serverSays({ owner: "none" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(rejoinsSent()).toEqual(["vc"]));
  });

  it("should let the call go, sending no leave, when another device of the user took it", async () => {
    serverSays({ owner: "other", channel_id: "vc" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.DUPLICATE_IDENTITY));

    await vi.waitFor(() => expect(useVoiceStore.getState().currentVoiceChannelId).toBeNull());
    expect(useVoiceStore.getState().wasReplaced).toBe(true);
    expect(rejoinsSent()).toEqual([]);
    expect(leavesSent()).toEqual([]);
    expect(h.leaveVoiceSession).not.toHaveBeenCalled();
  });

  // The same call, moved: it keeps its join id. With a new one the server took the follow for another
  // call — a takeover meanwhile was undone by it, and a kick after the move by its re-send.
  it("should follow a move whose signal has not arrived yet, as the same call", async () => {
    serverSays({ owner: "this", channel_id: "target", server_id: "srv" });
    useVoiceStore.setState({ voiceJoinId: "j1", voiceJoinAcked: true });
    joinVoiceChannel.mockImplementation(async (channelId: string, _srv: string, call?: { joinId: string; acked: boolean }) => {
      useVoiceStore.setState({ currentVoiceChannelId: channelId, voiceJoinId: call?.joinId ?? "new", voiceJoinAcked: call?.acked ?? false });
      return { token: "t", url: "wss://lk", channel_id: channelId };
    });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.PARTICIPANT_REMOVED));

    await vi.waitFor(() => expect(wsSend).toHaveBeenCalledWith("voice_join", expect.objectContaining({
      channel_id: "target", intent: "reassert", join_id: "j1",
    })));
    expect(joinVoiceChannel).toHaveBeenCalledWith("target", "srv", { joinId: "j1", acked: true });
  });

  it("should rejoin a call the server reaped", async () => {
    serverSays({ owner: "none", ended: "reaped" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.PARTICIPANT_REMOVED));

    await vi.waitFor(() => expect(rejoinsSent()).toEqual(["vc"]));
  });

  it("should drop a call that was ended on purpose", async () => {
    serverSays({ owner: "none", ended: "removed" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(DisconnectReason.PARTICIPANT_REMOVED));

    await vi.waitFor(() => expect(handleForceDisconnect).toHaveBeenCalledTimes(1));
    expect(rejoinsSent()).toEqual([]);
  });

  it("should tell the server when it gives the call up because no token can be had", async () => {
    serverSays({ owner: "this", channel_id: "vc" });
    fetchVoiceToken.mockResolvedValue({ failure: "refused" });
    useVoiceStore.setState({ voiceJoinId: "j1" });
    render(<VoiceProvider>{null}</VoiceProvider>);

    act(() => h.room.onDisconnected?.(undefined));

    await vi.waitFor(() => expect(leaveVoiceChannel).toHaveBeenCalledTimes(1));
    expect(leavesSent()).toEqual([["voice_leave", { channel_id: "vc", leave_id: expect.any(String), reason: "rejoin_failed", join_id: "j1" }]]);
    await vi.waitFor(() =>
      expect(h.leaveVoiceSession).toHaveBeenCalledWith("vc", expect.any(String), leavesSent()[0][1].leave_id, "j1", "rejoin_failed")
    );
  });
});

describe("direct call drops", () => {
  it("rejoins with call credentials and ignores callbacks from a retired attempt", async () => {
    useP2PCallStore.setState({ activeCall: { id: "dm", status: "active" } as P2PCall });
    useVoiceStore.setState({
      voiceTarget: { kind: "call", callId: "dm" },
      currentVoiceChannelId: null, currentVoiceServerId: null,
      isStreaming: true, watchingScreenShares: { peer: true },
    });
    h.getCallToken.mockResolvedValue({ success: true, data: {
      token: "renewed", url: "wss://lk", e2ee_enabled: false,
    } });
    const view = render(<VoiceProvider>{null}</VoiceProvider>);
    const previousDrop = h.room.onDisconnected;
    // The desktop helper shares over its own connection, but its sound went with this one.
    const epoch = useVoiceStore.getState()._nativeCaptureEpoch;
    useVoiceStore.setState({ isNativeCapturing: true, nativeCapture: { engine: "smooth", startedAt: 1 } });
    await act(async () => { previousDrop?.(DisconnectReason.SIGNAL_CLOSE); });
    expect(useVoiceStore.getState()).toMatchObject({ isNativeCapturing: false, nativeCapture: null });
    expect(useVoiceStore.getState()._nativeCaptureEpoch).toBeGreaterThan(epoch);
    expect(h.getCallToken).toHaveBeenCalledOnce();
    expect(fetchVoiceToken).not.toHaveBeenCalled();
    expect(wsSend).not.toHaveBeenCalled();
    expect(useVoiceStore.getState()).toMatchObject({
      livekitToken: "renewed", isStreaming: false, watchingScreenShares: {},
    });
    act(() => { h.room.onConnected?.(); previousDrop?.(DisconnectReason.ROOM_DELETED); });
    expect(useP2PCallStore.getState().mediaStatus).toBe("connected");
    expect(useVoiceStore.getState().livekitToken).toBe("renewed");
    view.unmount();
    useP2PCallStore.getState().cleanup();
  });
});
