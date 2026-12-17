import { reportMedia } from "../../errorReporting";
import { useEffect } from "react";
import i18n from "../../i18n";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { announceCamera } from "../../utils/cameraPresence";
import { NativeVoice, type NativeCameraState } from "../../utils/nativePlugins";

/** Keep capture independent of the visible tab and of the lifetime of the control bar. */
export default function NativeRoomCamera() {
  const target = useVoiceStore((s) => s.voiceTarget);
  useEffect(() => {
    if (!target) return;
    let disposed = false;
    let received = false;
    let busy = false;
    let state: NativeCameraState | null = null;
    let requested = target.kind === "call" && useP2PCallStore.getState().isVideoOn;
    const current = () => !disposed && useVoiceStore.getState().voiceTarget === target;
    const hidden = () => {
      if (!state || !current()) return;
      void NativeVoice.setHiddenCameras({
        generation: state.generation, userIds: [...useRoomCameraStore.getState().hidden],
      }).catch(() => {});
    };
    const unsubscribe = useRoomCameraStore.subscribe((next, prev) => {
      if (next.hidden !== prev.hidden) hidden();
    });

    async function change(enabled: boolean, flip = false) {
      if (!state?.allowed || !current() || busy) return;
      busy = true;
      sync();
      try {
        await NativeVoice.changeCamera({ generation: state.generation, enabled, flip });
      } catch {
        if (current()) {
          reportMedia("video.camera.failed", { scope: target?.kind === "call" ? "dm" : "channel" });
          useToastStore.getState().addToast("error", i18n.t("common:callCameraFailed"));
        }
      } finally {
        busy = false;
        sync();
      }
    }

    function sync() {
      if (!current()) return;
      const on = !!state?.cameras.includes(state.localId);
      const before = useRoomCameraStore.getState().publishingIn;
      const publishingIn = on && target?.kind === "channel" ? target.channelId : null;
      useRoomCameraStore.setState({
        native: state, denied: !!state && !state.allowed, publishingIn,
        controls: state?.allowed ? {
          on, busy, deviceId: state.front ? "front" : "back", devices: [],
          toggle: () => void change(!on), select: () => void change(true, true),
        } : null,
      });
      if (before !== publishingIn) announceCamera();
      if (target?.kind === "call" && state && !busy && !requested) {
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
        if (!state.cameras.includes(state.localId)) void change(true);
      }
      sync();
    }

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
      void listener.then((handle) => handle.remove()).catch(() => {});
      useRoomCameraStore.setState({ native: null, controls: null, denied: false, publishingIn: null, hidden: new Set() });
    };
  }, [target]);
  return null;
}
