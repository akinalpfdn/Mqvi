import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isCapacitor } from "../../utils/constants";
import CameraPicker from "./controls/CameraPicker";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { cameraGeometry } from "./cameraGeometry";
import { useCameraPreview } from "./privateView";
import { VideoTrack, type TrackReference } from "@livekit/components-react";
import { useTranslation } from "react-i18next";

type CameraVideoProps = {
  camera: TrackReference;
  local: boolean;
  compact?: boolean;
  focused: boolean;
  onFocusCamera: () => void;
};

export default function CameraVideo({ camera, local, compact, focused, onFocusCamera }: CameraVideoProps) {
  const { t } = useTranslation("voice");
  const mobile = useIsMobile();
  const pendingClick = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pendingClick.current), []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState<number>();
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const measure = () => {
      if (video.videoWidth && video.videoHeight) setRatio(video.videoWidth / video.videoHeight);
    };
    measure();
    video.addEventListener("resize", measure);
    return () => video.removeEventListener("resize", measure);
  }, []);

  const label = t(focused ? "exitCameraFocus" : "focusCamera");
  const preview = useCameraPreview(camera.participant.identity, onFocusCamera);
  return (
    <div className="camera-surface">
      <button type="button" className="voice-camera-button" title={label} aria-label={label}
        aria-pressed={focused} style={cameraGeometry(ratio)}
        onClick={(event) => {
          // Keep the video under the pointer until a possible double click has completed.
          window.clearTimeout(pendingClick.current);
          if (event.detail === 0) onFocusCamera();
          else if (event.detail === 1) pendingClick.current = window.setTimeout(onFocusCamera, 220);
        }}
        onDoubleClick={(event) => {
          window.clearTimeout(pendingClick.current);
          const video = event.currentTarget.querySelector("video");
          if (document.fullscreenElement === video) void document.exitFullscreen?.().catch(() => {});
          else void video?.requestFullscreen?.().catch(() => {});
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && focused && !document.fullscreenElement) {
            event.stopPropagation();
            onFocusCamera();
          }
        }}
        {...preview}>
        <VideoTrack ref={videoRef} trackRef={camera} manageSubscription muted className={local ? "call-camera local" : "call-camera"} />
      </button>
      {local && !compact && !preview && !mobile && !isCapacitor() && (
        <CameraPicker className="camera-options screen-share-panel-btn">
          <span aria-hidden="true">•••</span>
        </CameraPicker>
      )}
    </div>
  );
}
