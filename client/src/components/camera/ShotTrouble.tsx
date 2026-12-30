import { useTranslation } from "react-i18next";

const TEXTS = {
  denied: "shotNeedsCamera",
  blocked: "shotCameraBlocked",
  failed: "shotCameraFailed",
  inUse: "shotCameraInUse",
};

type Props = { trouble: keyof typeof TEXTS; onRetry: () => void; onSettings: () => void; onSystem: () => void };

/** Why there is no picture, and what can be done about it. */
export default function ShotTrouble({ trouble, onRetry, onSettings, onSystem }: Props) {
  const { t } = useTranslation("chat");
  // Without access for this app, what it asks the phone's camera app for is refused as well.
  const hasSystemCamera = trouble === "failed" || trouble === "inUse";
  return (
    <div className="shot-trouble" role="alert">
      <p>{t(TEXTS[trouble])}</p>
      {trouble === "blocked"
        ? <button type="button" className="settings-btn" onClick={onSettings}>{t("shotOpenSettings")}</button>
        : <button type="button" className="settings-btn" onClick={onRetry}>{t(trouble === "denied" ? "shotAllow" : "shotRetry")}</button>}
      {hasSystemCamera && <button type="button" className="settings-btn settings-btn-secondary" onClick={onSystem}>{t("shotSystemCamera")}</button>}
    </div>
  );
}
