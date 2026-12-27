import { reportMedia } from "../../errorReporting";
import { useAuthStore } from "../../stores/authStore";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import CameraFlip from "./CameraFlip";
import { cameraGeometry } from "./cameraGeometry";
import { useCameraPreview } from "./privateView";
import VoiceParticipantTile from "./VoiceParticipantTile";

type Props = {
  userId: string;
  compact: boolean;
  direct: boolean;
  muted: boolean;
  camera: boolean;
  ratio?: number;
  hidden: boolean;
  focused: boolean;
  onFocus: () => void;
  register: (id: string, el: HTMLElement | null) => void;
};

export default function NativeVoiceParticipant({
  userId, compact, direct, muted, camera, ratio, hidden, focused, onFocus, register,
}: Props) {
  const { t } = useTranslation("voice");
  const rawSpeaking = useVoiceStore((s) => s.activeSpeakers[userId] ?? false);
  // Active speaker and publication updates arrive separately. Ignore short overlaps.
  useEffect(() => {
    if (!direct || !muted || !rawSpeaking || useAuthStore.getState().user?.id === userId) return;
    const timer = setTimeout(() => reportMedia("mic.remote.speaking_while_muted", { scope: "dm" }), 2000);
    return () => clearTimeout(timer);
  }, [direct, muted, rawSpeaking, userId]);
  const streaming = useVoiceStore((s) => direct && s.nativeScreenShares.some((share) => share.userId === userId));
  const ref = useCallback((el: HTMLButtonElement | null) => register(userId, el), [register, userId]);
  const preview = useCameraPreview(userId, onFocus);
  return (
    <VoiceParticipantTile userId={userId} rawSpeaking={rawSpeaking} compact={compact}
      callMedia={direct ? { muted, streaming } : undefined} cameraAvailable={camera}
      camera={camera && !hidden && (
        <div className="camera-surface">
          <button ref={ref} type="button" className="voice-camera-button" aria-pressed={focused} style={cameraGeometry(ratio)}
            aria-label={t(focused ? "exitCameraFocus" : "focusCamera")} onClick={onFocus} {...preview}>
            <span className="call-camera native" />
          </button>
          {/* A strip's video is smaller than a finger; opened large it has the button. */}
          {!compact && <CameraFlip userId={userId} />}
        </div>
      )} />
  );
}
