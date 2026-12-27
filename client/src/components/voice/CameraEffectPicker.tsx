import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocalParticipant, VideoTrack } from "@livekit/components-react";
import { Track } from "livekit-client";
import { CAMERA_BACKGROUNDS, CAMERA_EFFECTS, type CameraEffect } from "../../camera/cameraEffects";
import { cameraEffectBlocker } from "../../camera/effectSupport";
import { useCameraPreview } from "../../camera/useCameraPreview";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../stores/roomCameraStore";
import LoadingIndicator from "../shared/LoadingIndicator";
import Modal from "../shared/Modal";

/** What the user looks like before others see it, and the choice of what stands behind them. */
export default function CameraEffectPicker() {
  const { t } = useTranslation("voice");
  const close = useCameraEffectStore((s) => s.closePicker);
  const effect = useCameraEffectStore((s) => s.effect);
  const setEffect = useCameraEffectStore((s) => s.setEffect);
  const [blocker] = useState(cameraEffectBlocker);

  return (
    <Modal isOpen onClose={close} title={t("cameraBackground")}>
      <div className="camera-effects">
        <CameraEffectPreview />
        {blocker && <p className="camera-effects-note">{t(`cameraEffectError_${blocker}`)}</p>}
        <div className="camera-effects-grid" role="radiogroup" aria-label={t("cameraBackground")}>
          {CAMERA_EFFECTS.map((option) => (
            <EffectTile key={option} option={option} selected={option === effect}
              disabled={!!blocker && option !== "none"} onSelect={setEffect} />
          ))}
        </div>
        <p className="camera-effects-hint">{t("cameraBackgroundHint")}</p>
      </div>
    </Modal>
  );
}

function CameraEffectPreview() {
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
      {error && (
        <div className="camera-effects-error" role="alert">
          <p>{error}</p>
          <button type="button" className="settings-btn settings-btn-secondary" onClick={retry}>{t("cameraPreviewRetry")}</button>
        </div>
      )}
    </div>
  );
}

type EffectTileProps = {
  option: CameraEffect;
  selected: boolean;
  disabled: boolean;
  onSelect: (effect: CameraEffect) => void;
};

function EffectTile({ option, selected, disabled, onSelect }: EffectTileProps) {
  const { t } = useTranslation("voice");
  const image = CAMERA_BACKGROUNDS.find(({ id }) => id === option)?.image;
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled}
      className="camera-effect-tile" onClick={() => onSelect(option)}>
      <span className="camera-effect-swatch" data-effect={image ? undefined : option}>
        {image ? <img src={image} alt="" draggable={false} /> : <EffectIcon blurred={option === "blur"} />}
      </span>
      <span className="camera-effect-name">{t(`cameraEffect_${option}`)}</span>
    </button>
  );
}

function EffectIcon({ blurred }: { blurred: boolean }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" aria-hidden="true">
      {blurred ? (
        <>
          <circle cx="12" cy="9" r="3" fill="currentColor" stroke="none" />
          <path d="M6.5 19a5.5 5.5 0 0 1 11 0z" fill="currentColor" stroke="none" />
          <path d="M4 5h.01M4 10h.01M4 15h.01M20 5h.01M20 10h.01M20 15h.01M8 3h.01M16 3h.01" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m5.6 5.6 12.8 12.8" />
        </>
      )}
    </svg>
  );
}
