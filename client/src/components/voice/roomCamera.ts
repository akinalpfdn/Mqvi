import { ConnectionState, Track, VideoPresets, type Room } from "livekit-client";
import { CameraFeed } from "../../camera/cameraFeed";
import { reportEffectFailure, reportSlowEffect } from "../../camera/effectNotices";
import { CameraEffectError } from "../../camera/effectSession";
import { announceCamera } from "../../utils/cameraPresence";
import i18n from "../../i18n";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore, type VoiceTarget } from "../../stores/voiceStore";

// Older channel servers issued unrestricted grants. Only an explicit grant opts into Video.
export function mayPublishCamera(permissions: Room["localParticipant"]["permissions"]): boolean {
  return !!permissions?.canPublish && permissions.canPublishSources.includes(Track.sourceToProto(Track.Source.Camera));
}

export function ownRoomCamera(room: Room, target: VoiceTarget) {
  const participant = room.localParticipant;
  const callId = target.kind === "call" ? target.callId : null;
  let disposed = false;
  let busy = false;
  let deviceId = "";
  let devices: MediaDeviceInfo[] = [];
  let deviceRequest = 0;
  let camera: CameraFeed | undefined;
  let opening: AbortController | undefined;
  const scope = target.kind === "call" ? "dm" : "channel";

  const current = () => !disposed && useVoiceStore.getState().voiceTarget === target &&
    (!callId || useP2PCallStore.getState().activeCall?.id === callId) && mayPublishCamera(participant.permissions);

  // Both bars use the same list. Labels may only become available after capture.
  function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const request = ++deviceRequest;
    void navigator.mediaDevices.enumerateDevices().then((list) => {
      if (request !== deviceRequest || !current()) return;
      devices = list.filter((d) => d.kind === "videoinput" && d.deviceId);
      sync();
    }).catch(() => {}); // Default capture still works without a device list.
  }

  function sync() {
    if (!current()) return;
    const on = !!camera;
    useRoomCameraStore.setState({ controls: { on, busy, deviceId, devices, toggle, select } });
    if (!busy && target.kind === "channel") {
      const publishingIn = on ? target.channelId : null;
      if (useRoomCameraStore.getState().publishingIn !== publishingIn) {
        useRoomCameraStore.setState({ publishingIn });
        announceCamera();
      }
    }
    if (callId && !busy && useP2PCallStore.getState().isVideoOn !== on) {
      useP2PCallStore.setState({ isVideoOn: on });
    }
  }

  async function stop() {
    const feed = camera;
    camera = undefined;
    if (!feed) return;
    feed.stop();
    await participant.unpublishTrack(feed.track);
  }

  // Viewers must never see the room behind an effect that stopped: the camera goes off with it.
  function effectFailed(error: CameraEffectError) {
    if (!current()) return;
    reportEffectFailure(error, scope);
    void change(false);
  }

  async function change(enable: boolean) {
    // Record a user's stop immediately so a simultaneous DM rejoin cannot restart capture.
    if (!enable && callId) useP2PCallStore.setState({ isVideoOn: false });
    busy = true;
    sync();
    let feed: CameraFeed | null = null;
    try {
      if (camera) await stop();
      if (!enable || !current() || room.state !== ConnectionState.Connected) return;
      opening = new AbortController();
      // A device prompt can outlive a permission, move or call. Never publish into the next room.
      feed = await CameraFeed.open({
        deviceId,
        signal: opening.signal,
        isWanted: () => current() && room.state === ConnectionState.Connected,
        onEnded: () => { if (current()) void change(false); },
        onEffectFailed: effectFailed,
        onEffectSlow: (averageMs) => reportSlowEffect(averageMs, scope),
      });
      if (!feed) return;
      camera = feed;
      await participant.publishTrack(feed.track, {
        source: Track.Source.Camera, simulcast: true, videoEncoding: VideoPresets.h720.encoding,
      });
      if (!current()) await stop();
      else refreshDevices();
    } catch (error) {
      if (camera === feed) await stop().catch(() => {});
      if (!current()) return;
      if (error instanceof CameraEffectError) {
        reportEffectFailure(error, scope);
        return;
      }
      deviceId = "";
      useToastStore.getState().addToast("error", i18n.t("common:callCameraFailed"));
    } finally {
      opening = undefined;
      busy = false;
      sync();
    }
  }

  function toggle() {
    if (current() && !busy) void change(!camera);
  }

  function select(id: string) {
    if (!current() || busy || id === deviceId) return;
    deviceId = id;
    if (camera) void change(true);
    else sync();
  }

  const startWithCamera = callId && useP2PCallStore.getState().isVideoOn;
  // Defer capture until the effect is committed, including StrictMode's setup replay.
  queueMicrotask(() => {
    if (!current()) return;
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    refreshDevices();
    if (startWithCamera) toggle();
    else sync();
  });

  return () => {
    if (callId && useP2PCallStore.getState().activeCall?.id === callId &&
        room.state === ConnectionState.Connected && !mayPublishCamera(participant.permissions)) {
      useP2PCallStore.setState({ isVideoOn: false });
    }
    disposed = true;
    opening?.abort();
    navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices);
    const wasPublishing = useRoomCameraStore.getState().publishingIn !== null;
    useRoomCameraStore.setState({ controls: null, publishingIn: null });
    void stop().catch(() => {});
    if (wasPublishing && useVoiceStore.getState().voiceTarget === target) announceCamera();
  };
}
