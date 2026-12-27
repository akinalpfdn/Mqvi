import { useTranslation } from "react-i18next";

export default function CameraPreviewError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation("voice");
  return (
    <div className="camera-effects-error" role="alert">
      <p>{message}</p>
      <button type="button" className="settings-btn settings-btn-secondary" onClick={onRetry}>{t("cameraPreviewRetry")}</button>
    </div>
  );
}
