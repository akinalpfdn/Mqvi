import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";

export default function CameraPicker({ className, children }: { className: string; children?: ReactNode }) {
  const { t } = useTranslation("common");
  const controls = useRoomCameraStore((s) => s.controls);
  const devices = controls?.devices ?? [];
  const disabled = !controls || controls.busy;
  return (
    <label className={className + " camera-picker"} title={t("switchCamera")}>
      {children ?? <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
        <path d="M2 3l3 4 3-4H2z" />
      </svg>}
      <select aria-label={t("switchCamera")} disabled={disabled || (!devices.length && !controls?.deviceId)}
        value={controls?.deviceId ?? ""} onChange={(event) => controls?.select(event.currentTarget.value)}>
        <option value="">{t("defaultCamera")}</option>
        {devices.map((d, index) => (
          <option key={d.deviceId} value={d.deviceId}>{d.label || t("cameraDevice", { number: index + 1 })}</option>
        ))}
      </select>
    </label>
  );
}
