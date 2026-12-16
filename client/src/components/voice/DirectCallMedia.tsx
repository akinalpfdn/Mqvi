import { useEffect } from "react";
import { useConnectionState, useLocalParticipant } from "@livekit/components-react";
import { ConnectionState, VideoPresets } from "livekit-client";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { useTranslation } from "react-i18next";

/** Lives with the room, not the tab. A minimized video call keeps its camera. */
export default function DirectCallMedia({ callId }: { callId: string }) {
  const state = useConnectionState();
  const { localParticipant } = useLocalParticipant();
  const wanted = useP2PCallStore((s) => s.activeCall?.id === callId && s.isVideoOn);
  const { t } = useTranslation("common");

  useEffect(() => {
    if (useP2PCallStore.getState().activeCall?.id !== callId) return;
    if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
      useP2PCallStore.setState({ mediaStatus: "reconnecting" });
    } else if (state === ConnectionState.Connected) {
      useP2PCallStore.setState({ mediaStatus: "connected" });
    }
  }, [state, callId]);

  useEffect(() => {
    if (state !== ConnectionState.Connected || localParticipant.isCameraEnabled === wanted) return;
    let disposed = false;
    useP2PCallStore.setState({ _mediaChanging: true });
    void localParticipant.setCameraEnabled(wanted, { resolution: VideoPresets.h720.resolution })
      .then(() => {
        if (wanted && useP2PCallStore.getState().activeCall?.id !== callId) {
          return localParticipant.setCameraEnabled(false);
        }
      })
      .catch(() => {
        if (disposed || useP2PCallStore.getState().activeCall?.id !== callId) return;
        useP2PCallStore.setState({ isVideoOn: localParticipant.isCameraEnabled });
        useToastStore.getState().addToast("error", t("callCameraFailed"));
      })
      .finally(() => {
        if (!disposed) useP2PCallStore.setState({ _mediaChanging: false });
      });
    return () => {
      disposed = true;
      if (useP2PCallStore.getState().activeCall?.id === callId) {
        useP2PCallStore.setState({ _mediaChanging: false });
      }
    };
  }, [localParticipant, state, wanted, callId, t]);

  return null;
}
