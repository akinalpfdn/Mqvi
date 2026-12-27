import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useCameraEffectStore } from "../../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";

/** Not a device: opens the background picker and leaves the camera as it is. */
const BACKGROUND_OPTION = "mqvi:background";

export default function CameraPicker({ className, children }: { className: string; children?: ReactNode }) {
  const { t } = useTranslation("common");
  const { t: tv } = useTranslation("voice");
  const controls = useRoomCameraStore((s) => s.controls);
  const devices = controls?.devices ?? [];
  const disabled = !controls || controls.busy;
  function choose(value: string) {
    if (value === BACKGROUND_OPTION) useCameraEffectStore.getState().openPicker();
    else controls?.select(value);
  }
  return (
    <label className={className + " camera-picker"} title={tv("cameraOptions")}>
      {children ?? <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
        <path d="M2 3l3 4 3-4H2z" />
      </svg>}
      <select aria-label={tv("cameraOptions")} disabled={disabled}
        value={controls?.deviceId ?? ""} onChange={(event) => choose(event.currentTarget.value)}>
        <option value="">{t("defaultCamera")}</option>
        {devices.map((d, index) => (
          <option key={d.deviceId} value={d.deviceId}>{d.label || t("cameraDevice", { number: index + 1 })}</option>
        ))}
        <hr />
        <option value={BACKGROUND_OPTION}>{tv("cameraBackgroundOpen")}</option>
      </select>
    </label>
  );
}
