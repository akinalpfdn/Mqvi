import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionState, Track } from "livekit-client";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useToastStore } from "../../stores/toastStore";
import type { P2PCall } from "../../types";
import { CameraFeed, type CameraFeedOptions } from "../../camera/cameraFeed";
import { CameraEffectError } from "../../camera/effectSession";
import RoomMedia from "./RoomMedia";
import CameraControl from "./controls/CameraControl";

const { room, capture } = vi.hoisted(() => ({
  room: {
    state: "connected",
    localParticipant: {
      permissions: { canPublish: true, canPublishSources: [] as number[] },
      publishTrack: vi.fn(),
      unpublishTrack: vi.fn(),
    },
  },
  capture: vi.fn(),
}));
vi.mock("@livekit/components-react", () => ({
  useConnectionState: () => room.state,
  useRoomContext: () => room,
  useLocalParticipantPermissions: () => room.localParticipant.permissions,
}));
vi.mock("livekit-client", async (original) => ({
  ...await original<typeof import("livekit-client")>(),
  LocalVideoTrack: class {
    mediaStreamTrack: MediaStreamTrack;
    constructor(track: MediaStreamTrack) { this.mediaStreamTrack = track; }
    stop() { this.mediaStreamTrack.stop(); }
  },
}));
vi.mock("react-i18next", async (original) => ({
  ...await original<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const participant = room.localParticipant;
const camera = Track.sourceToProto(Track.Source.Camera);
const mic = Track.sourceToProto(Track.Source.Microphone);
const raw = Object.assign(new EventTarget(), { stop: vi.fn() });
const stream = { getVideoTracks: () => [raw] };
const view = () => <StrictMode><RoomMedia /><CameraControl variant="room" /></StrictMode>;
async function button() {
  const toggle = await screen.findByRole("button", { name: "toggleCamera" });
  await waitFor(() => expect(toggle).toBeEnabled());
  return toggle;
}

beforeEach(() => {
  vi.clearAllMocks();
  useVoiceStore.setState({ voiceJoinAcked: false, voiceJoinId: null, _wsSend: null });
  room.state = ConnectionState.Connected;
  participant.permissions = { canPublish: true, canPublishSources: [camera] };
  capture.mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: Object.assign(new EventTarget(), {
    getUserMedia: capture,
    enumerateDevices: async () => ["first", "second"].map((deviceId) => ({ kind: "videoinput", deviceId, label: deviceId })),
  }) });
  useVoiceStore.setState({ voiceTarget: { kind: "channel", channelId: "ch", serverId: "s" } });
  useP2PCallStore.setState({ activeCall: null, isVideoOn: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("camera publication in a JS room", () => {
  it("announces publishing and revocation only for the acknowledged channel join", async () => {
    const send = vi.fn();
    useVoiceStore.setState({ _wsSend: send, voiceJoinId: "join", voiceJoinAcked: true });
    const { rerender, unmount } = render(view());
    const toggle = await button();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    const join = { channel_id: "ch", join_id: "join" };
    await waitFor(() => expect(send).toHaveBeenCalledWith("voice_state_update_request", { ...join, is_camera_on: true }));
    act(() => useRoomCameraStore.getState().toggleHidden("peer"));
    participant.permissions.canPublishSources = [mic];
    rerender(view());
    expect(send).toHaveBeenLastCalledWith("voice_state_update_request", { ...join, is_camera_on: false });
    expect(useRoomCameraStore.getState().hidden.has("peer")).toBe(true);
    unmount();
    expect(useRoomCameraStore.getState().hidden.size).toBe(0);
  });

  it.each([{ sources: [mic] }, { sources: [] }])("hides the camera for missing or legacy grants ($sources)", async ({ sources }) => {
    participant.permissions.canPublishSources = sources;
    render(view());
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it("keeps the same controls from connection through device discovery in both bars", async () => {
    room.state = ConnectionState.Connecting;
    const enumerate = vi.spyOn(navigator.mediaDevices, "enumerateDevices");
    const bars = () => <><RoomMedia /><CameraControl variant="userBar" /><CameraControl variant="room" /></>;
    const { rerender } = render(bars());
    const toggles = screen.getAllByRole("button", { name: "toggleCamera" });
    const pickers = screen.getAllByRole("combobox");
    expect(pickers).toHaveLength(2);
    toggles.forEach((toggle) => expect(toggle).toBeDisabled());
    room.state = ConnectionState.Connected;
    rerender(bars());
    await waitFor(() => expect(pickers[0]).toBeEnabled());
    expect(enumerate).toHaveBeenCalledOnce();
    fireEvent.change(pickers[0], { target: { value: "second" } });
    expect(pickers[1]).toHaveValue("second");
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(toggles[0]);
    await waitFor(() => expect(toggles[1]).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(toggles[1]);
    await waitFor(() => expect(toggles[0]).toHaveAttribute("aria-pressed", "false"));
    expect(capture).toHaveBeenCalledOnce();
    expect(raw.stop).toHaveBeenCalledOnce();
  });

  it("allows camera without Speak and stops only that track on revocation, without restarting on re-grant", async () => {
    const { rerender } = render(view());
    const toggle = await button();
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({
      audio: false, video: expect.objectContaining({ height: expect.objectContaining({ max: 720 }) }),
    }));
    expect(participant.publishTrack).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ source: Track.Source.Camera, simulcast: true }));
    participant.permissions.canPublishSources = [mic];
    rerender(view());
    expect(screen.queryByRole("button")).toBeNull();
    expect(raw.stop).toHaveBeenCalledOnce();
    expect(participant.unpublishTrack).toHaveBeenCalledWith(participant.publishTrack.mock.calls[0][0]);
    participant.permissions.canPublishSources = [camera];
    rerender(view());
    expect((await button()).getAttribute("aria-pressed")).toBe("false");
    expect(capture).toHaveBeenCalledOnce();
  });

  it("discards a late capture when moved while the permission prompt is open", async () => {
    let resolve!: (value: typeof stream) => void;
    capture.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    render(view());
    fireEvent.click(await button());
    await waitFor(() => expect(capture).toHaveBeenCalledOnce());
    await act(async () => {
      useVoiceStore.setState({ voiceTarget: { kind: "channel", channelId: "other", serverId: "s" } });
      resolve(stream);
    });
    expect(raw.stop).toHaveBeenCalledOnce();
    expect(participant.publishTrack).not.toHaveBeenCalled();
  });

  it("switches the device in a voice DM and allows turning video back off", async () => {
    useVoiceStore.setState({ voiceTarget: { kind: "call", callId: "dm" } });
    useP2PCallStore.setState({ activeCall: { id: "dm", call_type: "voice" } as P2PCall });
    render(view());
    const toggle = await button();
    expect(capture).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await waitFor(() => expect(useP2PCallStore.getState().isVideoOn).toBe(true));
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "second" } });
    await waitFor(() => expect(participant.publishTrack).toHaveBeenCalledTimes(2));
    expect(capture).toHaveBeenLastCalledWith({
      audio: false, video: expect.objectContaining({ deviceId: { exact: "second" } }),
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(useP2PCallStore.getState().isVideoOn).toBe(false));
    expect(raw.stop).toHaveBeenCalledTimes(2);
  });

  it("starts video calls once and keeps the same camera across a signal reconnect", async () => {
    useVoiceStore.setState({ voiceTarget: { kind: "call", callId: "dm" } });
    useP2PCallStore.setState({ activeCall: { id: "dm", call_type: "video" } as P2PCall, isVideoOn: true });
    const { rerender } = render(view());
    await waitFor(() => expect(participant.publishTrack).toHaveBeenCalledOnce());
    room.state = ConnectionState.SignalReconnecting;
    rerender(view());
    expect(useP2PCallStore.getState().mediaStatus).toBe("reconnecting");
    room.state = ConnectionState.Connected;
    rerender(view());
    expect(useP2PCallStore.getState().mediaStatus).toBe("connected");
    expect(capture).toHaveBeenCalledOnce();
    expect(raw.stop).not.toHaveBeenCalled();
  });

  it("turns the camera off when its device disappears", async () => {
    render(view());
    const toggle = await button();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    await act(async () => { raw.dispatchEvent(new Event("ended")); });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(participant.unpublishTrack).toHaveBeenCalledOnce();
  });

  it("releases capture on publish failure and leaves the button usable", async () => {
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    participant.publishTrack.mockRejectedValueOnce(new Error("denied"));
    render(view());
    const toggle = await button();
    fireEvent.click(toggle);
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect(raw.stop).toHaveBeenCalledOnce();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.hasAttribute("disabled")).toBe(false);
  });

  it("turns the camera off and says so when its background effect stops", async () => {
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    const open = vi.spyOn(CameraFeed, "open");
    render(view());
    const toggle = await button();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-pressed")).toBe("true"));
    const options: CameraFeedOptions = open.mock.calls[0][0];
    await act(async () => { options.onEffectFailed(new CameraEffectError("failed")); });
    expect(raw.stop).toHaveBeenCalledOnce();
    expect(participant.unpublishTrack).toHaveBeenCalledOnce();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toast).toHaveBeenCalledOnce();
  });

  it("publishes nothing when the background effect cannot start", async () => {
    const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
    vi.spyOn(CameraFeed, "open").mockRejectedValueOnce(new CameraEffectError("gpu"));
    render(view());
    const toggle = await button();
    fireEvent.click(toggle);
    await waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect(participant.publishTrack).not.toHaveBeenCalled();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });

  it("aborts a camera that is still opening when the room is left", async () => {
    let options!: CameraFeedOptions;
    vi.spyOn(CameraFeed, "open").mockImplementationOnce((given) => { options = given; return new Promise(() => {}); });
    const { unmount } = render(view());
    fireEvent.click(await button());
    expect(options.signal.aborted).toBe(false);
    unmount();
    expect(options.signal.aborted).toBe(true);
  });
});
