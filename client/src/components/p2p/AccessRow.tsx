import { useCallAccess } from "../../hooks/useCallAccess";

export default function AccessRow() {
  const { isAllowed, open, t } = useCallAccess();
  if (isAllowed === undefined) return null;
  return (
    <div className="vs-section">
      <div className="vs-label">{t("fullScreenCalls")}</div>
      <div className="vs-desc">{t(isAllowed ? "fullScreenCallsOn" : "fullScreenCallsOff")}</div>
      <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void open()}>
        {t("fullScreenCallsSettings")}
      </button>
    </div>
  );
}
