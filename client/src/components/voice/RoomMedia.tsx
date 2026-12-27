import { useEffect } from "react";
import { useConnectionState, useLocalParticipantPermissions, useRoomContext } from "@livekit/components-react";
import { ConnectionState } from "livekit-client";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { useVoiceStore } from "../../stores/voiceStore";
import CameraEffectPicker from "./CameraEffectPicker";
import CameraEffectPreview from "./CameraEffectPreview";
import { mayPublishCamera, ownRoomCamera } from "./roomCamera";

/** Lives with the JS room, not the tab. A minimized call keeps its camera. */
export default function RoomMedia() {
  const state = useConnectionState();
  const room = useRoomContext();
  const target = useVoiceStore((s) => s.voiceTarget);
  const callId = target?.kind === "call" ? target.callId : null;
  useEffect(() => () => {
    useRoomCameraStore.setState({ hidden: new Set<string>() });
  }, [target]);

  const permissions = useLocalParticipantPermissions();
  const allowed = mayPublishCamera(permissions);
  const known = !!permissions;
  const reconnecting = state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting;
  const active = state === ConnectionState.Connected || reconnecting;

  useEffect(() => {
    if (!callId || useP2PCallStore.getState().activeCall?.id !== callId) return;
    if (reconnecting) {
      useP2PCallStore.setState({ mediaStatus: "reconnecting" });
    } else if (state === ConnectionState.Connected) {
      useP2PCallStore.setState({ mediaStatus: "connected" });
    }
  }, [state, callId, reconnecting]);

  useEffect(() => {
    if (!active || !target || !known) return;
    if (!allowed) {
      useRoomCameraStore.setState({ denied: true });
      return () => useRoomCameraStore.setState({ denied: false });
    }
    return ownRoomCamera(room, target);
  }, [room, target, active, known, allowed]);

  const isPickerOpen = useCameraEffectStore((s) => s.isPickerOpen);
  const canPublish = active && allowed;
  // The picker belongs to this room's camera: it must not reopen by itself in the next one.
  useEffect(() => {
    if (!canPublish) return;
    return () => useCameraEffectStore.getState().closePicker();
  }, [canPublish, target]);

  return isPickerOpen && canPublish ? <CameraEffectPicker preview={<CameraEffectPreview />} /> : null;
}
