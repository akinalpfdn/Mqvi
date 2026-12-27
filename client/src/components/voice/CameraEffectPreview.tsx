import { useTranslation } from "react-i18next";
import { useLocalParticipant, VideoTrack } from "@livekit/components-react";
import { Track } from "livekit-client";
import { useCameraPreview } from "../../camera/useCameraPreview";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import LoadingIndicator from "../shared/LoadingIndicator";
import CameraPreviewError from "./CameraPreviewError";

export default function CameraEffectPreview() {
  const { t } = useTranslation("voice");
  const controls = useRoomCameraStore((s) => s.controls);
  const { localParticipant, cameraTrack } = useLocalParticipant();
  // A camera already on the air is shown as others see it; a second capture could take it away.
  const inUse = !controls || controls.on || controls.busy;
  const { videoRef, state, retry } = useCameraPreview(!inUse, controls?.deviceId ?? "");
  const published = inUse && controls?.on && cameraTrack?.track ? cameraTrack : null;
  const error = !inUse && state.status === "error" ? state.message : null;
  const loading = !error && !published && (inUse || state.status === "loading");

  return (
    <div className="camera-effects-preview">
      {published
        ? <VideoTrack className="call-camera local" muted
            trackRef={{ participant: localParticipant, publication: published, source: Track.Source.Camera }} />
        : <video ref={videoRef} className="call-camera local" muted playsInline autoPlay
            aria-label={t("cameraPreview")} hidden={state.status !== "live"} />}
      {loading && <LoadingIndicator />}
      {error && <CameraPreviewError message={error} onRetry={retry} />}
    </div>
  );
}
