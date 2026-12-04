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
  getVoiceStates: vi.fn(),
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
vi.mock("./VoiceStateManager", () => ({ default: () => null }));
vi.mock("./NativeVoiceStateSync", () => ({ default: () => null }));
vi.mock("./PhoneScreenShareSync", () => ({ default: () => null }));
vi.mock("../../utils/nativePlugins", () => ({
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
  getVoiceStates: h.getVoiceStates,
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
import type { User } from "../../types";

const ME = "me";
const wsSend = vi.fn();
const leaveVoiceChannel = vi.fn();
const handleForceDisconnect = vi.fn();
const requestVoiceToken = vi.fn();

beforeEach(() => {
  h.nativeVoice = false;
  h.nativeDropped = null;
  h.nativeVoiceConnect.mockReset().mockResolvedValue(true);
  h.getVoiceStates.mockReset();
  h.addToast.mockReset();
  wsSend.mockReset();
  leaveVoiceChannel.mockReset();
  handleForceDisconnect.mockReset();
  requestVoiceToken.mockReset().mockResolvedValue({ token: { token: "new", url: "wss://lk" } });
  // Fixture: the drop decision reads only the id.
  useAuthStore.setState({ user: { id: ME } as unknown as User });
  useVoiceStore.setState({
    livekitUrl: "wss://lk",
    livekitToken: "live",
    e2eePassphrase: null,
    currentVoiceChannelId: "vc",
    currentVoiceServerId: "srv",
    wasReplaced: false,
    _wsSend: wsSend,
    leaveVoiceChannel,
    handleForceDisconnect,
    requestVoiceToken,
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
    requestVoiceToken.mockResolvedValue({ failure: "refused" });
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
    expect(h.nativeVoiceConnect).toHaveBeenCalledWith("wss://lk", "new", expect.any(Boolean), expect.any(Boolean));
    stillInTheCall();
  });
});
