import { act, render, screen, waitFor } from "@testing-library/react";
import "../../i18n";
import SystemCallStatus from "./SystemCallStatus";
import MicControl from "./controls/MicControl";
import { beforeEach, expect, it, vi } from "vitest";
import NativeDirectCall from "./NativeDirectCall";
import NativeRoomCamera from "./NativeRoomCamera";
import * as voiceApi from "../../api/voice";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { friendToUser } from "../../utils/friendUser";
import { useVoiceStore } from "../../stores/voiceStore";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import { INSTANCE_ID } from "../../utils/deviceId";

const h = vi.hoisted(() => ({
  audio: (() => {}) as (event: { kind: "audio"; muted: boolean; callId: string }) => void,
  ios: false,
  volumes: vi.fn(async () => {}),
  preferences: vi.fn(async () => {}),
  mic: vi.fn(async () => true),
  connect: vi.fn(async () => ({ connected: true })),
  camera: vi.fn(async () => {}),
  service: vi.fn(async () => {}),
  release: vi.fn(),
  system: vi.fn(),
  snapshot: vi.fn(),
  effect: vi.fn(async () => ({ needsImages: false })),
  effectEvent: (() => {}) as (event: { kind: "failed" } | { kind: "slow"; averageMs: number }) => void,
}));
vi.mock("../../utils/constants", async (original) => ({
  ...await original<typeof import("../../utils/constants")>(),
  getCapacitorPlatform: () => h.ios ? "ios" : "android",
  isCapacitor: () => true,
}));
vi.mock("../../utils/devicePermissions", () => ({ ensureMicPermission: h.mic }));
vi.mock("../../utils/nativePlugins", async (original) => ({
  ...await original<typeof import("../../utils/nativePlugins")>(),
  startVoiceCallService: h.service,
  stopNativeVoiceSession: h.release,
  NativeVoice: {
    setCallPreferences: h.preferences,
    setRemoteVolumes: h.volumes,
    addListener: async (name: string, listener: typeof h.audio) => {
      if (name === "nativeDirectCall") h.audio = listener;
      if (name === "nativeCameraEffect") h.effectEvent = listener as unknown as typeof h.effectEvent;
      return { remove: vi.fn() };
    },
    getCameraState: h.snapshot,
    connect: h.connect,
    changeCamera: h.camera,
    setCameraEffect: h.effect,
  },
}));
vi.mock("../../native/callNotifications", async (original) => ({
  ...await original<typeof import("../../native/callNotifications")>(), dismissIncomingCallUI: h.system,
}));
vi.mock("../../native/callRoom", async (original) => ({
  ...await original<typeof import("../../native/callRoom")>(),
  findAdoptableNativeCall: async () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  h.ios = false;
  vi.restoreAllMocks();
  useCameraEffectStore.setState({ effect: "none", isPickerOpen: false });
  useAuthStore.setState({ user: friendToUser({ id: "f", user_id: "me", username: "me", status: "accepted",
    display_name: null, avatar_url: null, user_status: "online", user_custom_status: null, created_at: "" }) });
  useVoiceStore.setState({
    voiceTarget: { kind: "call", callId: "dm" }, livekitUrl: "wss://example.invalid",
    livekitToken: "room", isMuted: false, isDeafened: false,
  });
  useP2PCallStore.setState({
    _adopted: null, isVideoOn: false, systemMuted: false,
    activeCall: {
      id: "dm", status: "active", call_type: "video", created_at: "",
      caller_id: "peer", caller_username: "peer", caller_display_name: null, caller_avatar: null,
      receiver_id: "me", receiver_username: "me", receiver_display_name: null, receiver_avatar: null,
      end_key: "end", keep_alive_ms: "5000",
    },
  });
  h.snapshot.mockResolvedValue({ generation: 2, localId: "me", front: true, allowed: true,
    cameras: [], muted: [], reconnecting: false });
});

it("shows only the current system mute and retains a deliberate mute", async () => {
  const event = (muted: boolean, callId = "dm") =>
    act(() => h.audio({ kind: "audio", muted, callId }));
  const { unmount } = render(<>
    <NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />
    <SystemCallStatus callId="dm" />
    <MicControl variant="room" showOptions={false} onToggleMute={vi.fn()} />
  </>);
  const mic = screen.getByRole("button");
  event(true, "old");
  expect(screen.queryByRole("status")).toBeNull();
  event(true);
  expect(mic).toHaveAttribute("aria-pressed", "true");
  expect(mic).toBeDisabled();
  expect(screen.getByRole("status")).toBeInTheDocument();
  expect(useP2PCallStore.getState().systemMuted).toBe(true);
  expect(useVoiceStore.getState().isMuted).toBe(false);
  expect(mic).toBeDisabled();
  act(() => useVoiceStore.setState({ isMuted: true }));
  event(false);
  expect(screen.queryByRole("status")).toBeNull();
  expect(mic).toBeEnabled();
  expect(mic).toHaveAttribute("aria-pressed", "true");
  unmount();
});

it("keeps CallKit switches current outside a room and stops syncing on unmount", () => {
  h.ios = true;
  useVoiceStore.setState({ voiceTarget: null, livekitToken: null, isMuted: true });
  const { unmount } = render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  expect(h.preferences).toHaveBeenLastCalledWith({ muted: true, deafened: false });
  act(() => useVoiceStore.setState({ isDeafened: true, masterVolume: 40, userVolumes: { peer: 0 } }));
  expect(h.volumes).toHaveBeenLastCalledWith(expect.objectContaining({ fallback: 0.4, microphone: { peer: 0 } }));
  expect(h.preferences).toHaveBeenLastCalledWith({ muted: true, deafened: true });
  unmount();
  useVoiceStore.setState({ isMuted: false });
  expect(h.preferences).toHaveBeenCalledTimes(2);
  expect(h.connect).not.toHaveBeenCalled();
});

it("joins with the end capability and publishes only an explicitly requested camera", async () => {
  useP2PCallStore.setState({ isVideoOn: true });
  const connected = vi.fn();
  render(<><NativeDirectCall connected={connected} dropped={vi.fn()} /><NativeRoomCamera /></>);
  await waitFor(() => expect(connected).toHaveBeenCalledOnce());
  expect(h.connect).toHaveBeenCalledWith(expect.objectContaining({
    callId: "dm", instanceId: INSTANCE_ID, token: "room", endKey: "end", keepAliveMs: 5000,
    accountId: "me", peerId: "peer", video: true,
  }));
  await waitFor(() => expect(h.camera).toHaveBeenCalled());
  expect(h.camera).toHaveBeenCalledExactlyOnceWith({ generation: 2, enabled: true, flip: false });
});

it("gives the native side the key a moved call came with, and none to a call that never moved", async () => {
  const { unmount } = render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  await waitFor(() => expect(h.connect).toHaveBeenCalledOnce());
  expect(h.connect.mock.calls[0]).not.toEqual([expect.objectContaining({ rejoinKey: expect.anything() })]);
  unmount();
  useP2PCallStore.setState((s) => ({ activeCall: s.activeCall && { ...s.activeCall, rejoin_key: "back" } }));
  render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  await waitFor(() => expect(h.connect).toHaveBeenCalledTimes(2));
  expect(h.connect).toHaveBeenLastCalledWith(expect.objectContaining({ endKey: "end", rejoinKey: "back" }));
});

it("lets go without hanging up when the native side says the call moved", async () => {
  const ws = vi.fn();
  useP2PCallStore.setState({ _sendWS: ws });
  render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  await act(async () => (h.audio as unknown as (event: object) => void)({ kind: "moved", callId: "dm" }));
  expect(useP2PCallStore.getState().activeCall).toBeNull();
  expect(ws).not.toHaveBeenCalledWith("p2p_call_end", expect.anything());
  expect(h.release).toHaveBeenCalledWith("dm");
});

it("applies Android's mute replay on claim when the resume event preceded adoption", async () => {
  const state = useP2PCallStore.getState();
  const voice = useVoiceStore.getState();
  const call = state.activeCall;
  if (!call) throw new Error("Missing DM fixture");
  const token = vi.spyOn(voiceApi, "getCallToken").mockResolvedValueOnce({
    success: true, data: { token: "room", url: "wss://example.invalid", e2ee_enabled: false },
  });
  const refresh = vi.spyOn(useNativeAudioRouteStore.getState(), "refresh").mockResolvedValue(undefined);
  useVoiceStore.setState({ voiceTarget: null, livekitToken: null });
  useP2PCallStore.setState({ activeCall: null });
  const mute = { kind: "audio" as const, callId: "dm", muted: true };
  h.connect.mockImplementationOnce(async () => {
    h.audio(mute);
    return { connected: true };
  });
  const connected = vi.fn();
  const view = render(<>
    <NativeDirectCall connected={connected} dropped={vi.fn()} />
    <SystemCallStatus callId="dm" />
    <MicControl variant="room" showOptions={false} onToggleMute={vi.fn()} />
  </>);
  try {
    act(() => state.holdAdoptableCall({
      callId: "dm", instanceId: "notification", isCaller: false, state: "connected",
      micEnabled: true, deafened: false, videoEnabled: false, remoteVideo: false,
      volume: 100, facing: "front", inCallKit: false,
    }));
    act(() => h.audio(mute));
    expect(useP2PCallStore.getState().systemMuted).toBe(false);
    expect(h.connect).not.toHaveBeenCalled();

    await act(async () => state.handleCallAdopted(call));
    await waitFor(() => expect(connected).toHaveBeenCalledOnce());
    expect(h.connect).toHaveBeenCalledWith(expect.objectContaining({ callId: "dm", adoptFrom: "notification" }));
    const mic = screen.getByRole("button");
    expect(mic).toBeDisabled();
    expect(mic).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toBeInTheDocument();
    act(() => h.audio({ ...mute, callId: "old", muted: false }));
    expect(mic).toBeDisabled();
    act(() => h.audio({ ...mute, muted: false }));
    expect(mic).toBeEnabled();
    expect(mic).toHaveAttribute("aria-pressed", "false");
  } finally {
    view.unmount();
    const { _durationInterval, _adoptTimer } = useP2PCallStore.getState();
    if (_durationInterval) clearInterval(_durationInterval);
    if (_adoptTimer) clearTimeout(_adoptTimer);
    useP2PCallStore.setState(state);
    useVoiceStore.setState(voice);
    refresh.mockRestore();
    token.mockRestore();
  }
});

it("adopts a notification without a second permission request or opening the camera on a video call", async () => {
  const refresh = vi.fn(async () => {});
  useNativeAudioRouteStore.setState({ refresh });
  useP2PCallStore.setState({ _adopted: { callId: "dm", instanceId: "notification", inCallKit: false } });
  const connected = vi.fn();
  render(<><NativeDirectCall connected={connected} dropped={vi.fn()} /><NativeRoomCamera /></>);
  await waitFor(() => expect(connected).toHaveBeenCalledOnce());
  expect(h.connect).toHaveBeenCalledWith(expect.objectContaining({ adoptFrom: "notification" }));
  expect(h.mic).not.toHaveBeenCalled();
  expect(h.camera).not.toHaveBeenCalled();
  expect(useP2PCallStore.getState()._adopted).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it("adopts CallKit video with the existing microphone and starts the requested camera once", async () => {
  useP2PCallStore.setState({
    _adopted: { callId: "dm", instanceId: "ios", inCallKit: true }, isVideoOn: true,
  });
  const connected = vi.fn();
  render(<><NativeDirectCall connected={connected} dropped={vi.fn()} /><NativeRoomCamera /></>);
  await waitFor(() => expect(connected).toHaveBeenCalledOnce());
  expect(h.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    callId: "dm", adoptFrom: "ios", peerName: "peer", video: true,
  }));
  expect(h.mic).not.toHaveBeenCalled();
  await waitFor(() => expect(h.camera).toHaveBeenCalled());
  expect(h.camera).toHaveBeenCalledExactlyOnceWith({ generation: 2, enabled: true, flip: false });
});

it("ignores a delayed microphone permission after the call ends", async () => {
  let allow!: (value: boolean) => void;
  h.mic.mockImplementationOnce(() => new Promise((resolve) => { allow = resolve; }));
  render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  await waitFor(() => expect(h.mic).toHaveBeenCalledOnce());
  await act(async () => {
    useVoiceStore.setState({ voiceTarget: null });
    allow(true);
  });
  expect(h.service).not.toHaveBeenCalled();
  expect(h.connect).not.toHaveBeenCalled();
});

it("binds a group callback and recovery to the membership, not the caller's DM", async () => {
  const call = useP2PCallStore.getState().activeCall!;
  useP2PCallStore.setState({ activeCall: { ...call, group: {
    id: "team", membership_id: "m1", name: "Team", participants: [], rejoinKey: "media",
  } } });
  render(<NativeDirectCall connected={vi.fn()} dropped={vi.fn()} />);
  await waitFor(() => expect(h.connect).toHaveBeenCalledWith(expect.objectContaining({
    accountId: "me", peerId: "group:team:m1", groupId: "team", rejoinKey: "media", endKey: "end",
  })));
});

/** The room camera alone, with a call that starts with video. */
async function openCamera() {
  useP2PCallStore.setState({ isVideoOn: true });
  const view = render(<NativeRoomCamera />);
  await waitFor(() => expect(h.snapshot).toHaveBeenCalled());
  return view;
}

it("tells the app the chosen background before the camera starts", async () => {
  useCameraEffectStore.setState({ effect: "blur" });
  await openCamera();
  await waitFor(() => expect(h.camera).toHaveBeenCalled());
  expect(h.effect).toHaveBeenCalledWith({ key: "blur", kind: "blur" });
  expect(h.effect.mock.invocationCallOrder[0]).toBeLessThan(h.camera.mock.invocationCallOrder[0]);
});

it("keeps the camera off when the app cannot take the background", async () => {
  const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
  h.effect.mockRejectedValue(new Error("unusable"));
  useCameraEffectStore.setState({ effect: "blur" });
  await openCamera();
  await waitFor(() => expect(toast).toHaveBeenCalled());
  expect(h.camera).not.toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  h.effect.mockResolvedValue({ needsImages: false });
});

it("turns a running camera off when another background cannot be taken", async () => {
  vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
  h.snapshot.mockResolvedValue({ generation: 2, localId: "me", front: true, allowed: true,
    cameras: ["me"], muted: [], reconnecting: false });
  await openCamera();
  await waitFor(() => expect(useRoomCameraStore.getState().controls?.on).toBe(true));
  h.effect.mockRejectedValueOnce(new Error("unusable"));
  act(() => useCameraEffectStore.getState().setEffect("blur"));
  await waitFor(() => expect(h.camera).toHaveBeenCalledExactlyOnceWith({ generation: 2, enabled: false, flip: false }));
});

it("turns a camera off that was still starting when its background was refused", async () => {
  vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
  let started!: () => void;
  h.camera.mockImplementationOnce(() => new Promise<void>((resolve) => { started = resolve; }));
  await openCamera();
  await waitFor(() => expect(h.camera).toHaveBeenCalledOnce());
  h.effect.mockRejectedValueOnce(new Error("no room on the phone"));
  act(() => useCameraEffectStore.getState().setEffect("blur"));
  // Not after the start: the app puts the two in order itself.
  await waitFor(() => expect(h.camera).toHaveBeenLastCalledWith({ generation: 2, enabled: false, flip: false }));
  await act(async () => started());
});

it("says why the app turned the camera off", async () => {
  const toast = vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
  await openCamera();
  act(() => h.effectEvent({ kind: "failed" }));
  expect(toast).toHaveBeenCalledWith("error", expect.stringContaining("your camera stays off"));
  act(() => h.effectEvent({ kind: "slow", averageMs: 80 }));
  expect(toast).toHaveBeenCalledWith("warning", expect.any(String), expect.any(Number));
});

it("does not turn the camera on after all when the background it waited for was refused", async () => {
  vi.spyOn(useToastStore.getState(), "addToast").mockImplementation(() => {});
  let refuse!: (error: Error) => void;
  useCameraEffectStore.setState({ effect: "blur" });
  h.effect.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
  await openCamera();
  await waitFor(() => expect(h.effect).toHaveBeenCalled());
  await act(async () => refuse(new Error("no room on the phone")));
  await waitFor(() => expect(h.camera).toHaveBeenLastCalledWith({ generation: 2, enabled: false, flip: false }));
  expect(h.camera).not.toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
});
