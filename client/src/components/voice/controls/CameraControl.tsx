import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";
import { getCapacitorPlatform } from "../../../utils/constants";
import MediaToggleIcon from "./MediaToggleIcon";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type CameraControlProps = {
  variant: VoiceControlVariant;
  showOptions?: boolean;
};

export default function CameraControl({ variant, showOptions = true }: CameraControlProps) {
  const { t } = useTranslation("common");
  const { controls, denied } = useRoomCameraStore();
  if (getCapacitorPlatform() === "ios") return null;

  // Keep both slots stable while LiveKit connects and the device list arrives.
  const classes = VOICE_CONTROL_CLASSES[variant];
  const disabled = !controls || controls.busy;
  const on = controls?.on ?? false;
  const devices = controls?.devices ?? [];
  return (
    <div className={classes.group + " camera-control"} aria-hidden={denied}>
      <button type="button" className={controlClass(classes.button, classes.off, !on)}
        disabled={disabled} onClick={controls?.toggle}
        title={t("toggleCamera")} aria-label={t("toggleCamera")} aria-pressed={on}>
        <MediaToggleIcon kind="camera" off={!on} />
      </button>
      {showOptions && getCapacitorPlatform() !== "android" && (
        <label className={classes.chevron + " camera-picker"} title={t("switchCamera")}>
          <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
            <path d="M2 3l3 4 3-4H2z" />
          </svg>
          <select aria-label={t("switchCamera")} disabled={disabled || (!devices.length && !controls?.deviceId)}
            value={controls?.deviceId ?? ""} onChange={(event) => controls?.select(event.currentTarget.value)}>
            <option value="">{t("defaultCamera")}</option>
            {devices.map((d, index) => (
              <option key={d.deviceId} value={d.deviceId}>{d.label || t("cameraDevice", { number: index + 1 })}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
