import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CAMERA_BACKGROUNDS, CAMERA_EFFECTS, type CameraEffect } from "../../camera/cameraEffects";
import { cameraEffectBlocker } from "../../camera/effectSupport";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import Modal from "../shared/Modal";

/** The choice of what stands behind the user, under `preview`: what they look like before others see it. */
export default function CameraEffectPicker({ preview }: { preview: ReactNode }) {
  const { t } = useTranslation("voice");
  const close = useCameraEffectStore((s) => s.closePicker);
  const effect = useCameraEffectStore((s) => s.effect);
  const setEffect = useCameraEffectStore((s) => s.setEffect);
  const [blocker] = useState(cameraEffectBlocker);

  return (
    <Modal isOpen onClose={close} title={t("cameraBackground")}>
      <div className="camera-effects">
        {preview}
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
