/**
 * CameraFlip — front or back camera, in the corner of the user's own video in the mobile apps. Beside the
 * video's own button, never inside it: that one swaps, focuses and drags.
 */
import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../stores/roomCameraStore";

export default function CameraFlip({ userId }: { userId: string }) {
  const { t } = useTranslation("common");
  const controls = useRoomCameraStore((s) => s.native?.localId === userId ? s.controls : null);
  if (!controls) return null;
  const label = t("switchCamera");
  return (
    <button type="button" className="camera-flip over-video" title={label} aria-label={label} disabled={controls.busy}
      data-back={controls.deviceId === "back" || undefined}
      onClick={() => controls.select(controls.deviceId === "front" ? "back" : "front")}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 4v6h-6M3 20v-6h6M4 9a9 9 0 0 1 16-2l1 3M20 15a9 9 0 0 1-16 2l-1-3" />
      </svg>
    </button>
  );
}
