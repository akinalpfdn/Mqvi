import { reportEffectFailure, reportSlowEffect } from "../../camera/effectNotices";
import { CameraEffectError } from "../../camera/effectSession";
import { syncNativeCameraEffect } from "../../camera/nativeCameraEffect";
import { reportMedia } from "../../errorReporting";
import { useEffect } from "react";
import i18n from "../../i18n";
import { useMicAccessStore } from "../../stores/micAccessStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { announceCamera } from "../../utils/cameraPresence";
import { NativeVoice, type NativeCameraState } from "../../utils/nativePlugins";
import CameraEffectPicker from "./CameraEffectPicker";
import NativeCameraPreview from "./NativeCameraPreview";

/** Keep capture independent of the visible tab and of the lifetime of the control bar. */
export default function NativeRoomCamera() {
  const target = useVoiceStore((s) => s.voiceTarget);
  useEffect(() => {
    if (!target) return;
    let disposed = false;
    let received = false;
    /** Requests the app has not answered yet. */
    let pending = 0;
    let wanted = false;
    let state: NativeCameraState | null = null;
    const scope = target.kind === "call" ? "dm" : "channel";
    let requested = target.kind === "call" && useP2PCallStore.getState().isVideoOn;
    const current = () => !disposed && useVoiceStore.getState().voiceTarget === target;
    const isOn = () => !!state?.cameras.includes(state.localId);
    /** What the user asked for. The photo screen may have the camera at the moment. */
    const isMeant = () => isOn() || !!state?.paused;
    const hidden = () => {
      if (!state || !current()) return;
      void NativeVoice.setHiddenCameras({
        generation: state.generation, userIds: [...useRoomCameraStore.getState().hidden],
      }).catch(() => {});
    };
    const unsubscribe = useRoomCameraStore.subscribe((next, prev) => {
      if (next.hidden !== prev.hidden) hidden();
    });

    // The app puts requests in order and follows the last one, so turning off never has to wait.
    async function change(enabled: boolean, flip = false, automatic = false) {
      if (!state?.allowed || !current() || (pending > 0 && enabled)) return;
      wanted = enabled;
      pending++;
      sync();
      try {
        // One question at a time: the microphone's has the camera with it.
        if (enabled && target?.kind === "call") await useMicAccessStore.getState().askForCall(target.callId, true);
        // The app must know the chosen background before it captures anything.
        if (enabled) await syncNativeCameraEffect();
        if (!state || !current() || wanted !== enabled) return;
        await NativeVoice.changeCamera({ generation: state.generation, enabled, flip, ...(automatic && { automatic }) });
      } catch (error) {
        if (!current()) return;
        if (error instanceof CameraEffectError) {
          reportEffectFailure(error, scope);
        } else {
          reportMedia("video.camera.failed", { scope });
          useToastStore.getState().addToast("error", i18n.t("common:callCameraFailed"));
        }
      } finally {
        pending--;
        sync();
      }
    }

    function sync() {
      if (!current()) return;
      const on = isMeant();
      const before = useRoomCameraStore.getState().publishingIn;
      const publishingIn = isOn() && target?.kind === "channel" ? target.channelId : null;
      useRoomCameraStore.setState({
        native: state, denied: !!state && !state.allowed, publishingIn,
        controls: state?.allowed ? {
          on, busy: pending > 0, deviceId: state.front ? "front" : "back", devices: [],
          toggle: () => void change(!on), select: () => void change(true, true),
        } : null,
      });
      if (before !== publishingIn) announceCamera();
      if (target?.kind === "call" && state && !pending && !requested) {
        useP2PCallStore.setState({ isVideoOn: on, mediaStatus: state.reconnecting ? "reconnecting" : "connected" });
      }
    }

    function receive(next: NativeCameraState | { generation?: undefined }) {
      if (!current()) return;
      received = true;
      const previous = state?.generation;
      state = next.generation === undefined ? null : next;
      if (state && previous !== state.generation && useRoomCameraStore.getState().hidden.size) hidden();
      if (requested && state?.allowed) {
        requested = false;
        if (!isMeant()) void change(true, false, true);
      }
      sync();
    }

    async function followEffect() {
      try {
        await syncNativeCameraEffect();
      } catch (error) {
        if (!current() || !(error instanceof CameraEffectError)) return;
        reportEffectFailure(error, scope);
        // The app still shows the previous choice, which may be no background at all.
        if (pending || isMeant()) void change(false);
      }
    }
    void followEffect();
    const unfollow = useCameraEffectStore.subscribe((next, previous) => {
      if (next.effect !== previous.effect) void followEffect();
    });
    const effects = NativeVoice.addListener("nativeCameraEffect", (event) => {
      if (!current()) return;
      if (event.kind === "slow") reportSlowEffect(event.averageMs, scope);
      else if (event.kind === "failed") reportEffectFailure(new CameraEffectError("failed"), scope);
    });

    const listener = NativeVoice.addListener("nativeCameraState", receive);
    void listener.then(async () => {
      const snapshot = await NativeVoice.getCameraState();
      if (!received) receive(snapshot);
    }).catch(() => {
      if (!received && current()) reportMedia("video.state.failed");
    });
    return () => {
      disposed = true;
      unsubscribe();
      unfollow();
      useCameraEffectStore.getState().closePicker();
      void effects.then((handle) => handle.remove()).catch(() => {});
      void listener.then((handle) => handle.remove()).catch(() => {});
      useRoomCameraStore.setState({ native: null, controls: null, denied: false, publishingIn: null, hidden: new Set() });
    };
  }, [target]);
  const isPickerOpen = useCameraEffectStore((s) => s.isPickerOpen);
  const allowed = useRoomCameraStore((s) => !!s.controls);
  return isPickerOpen && allowed ? <CameraEffectPicker preview={<NativeCameraPreview />} /> : null;
}
