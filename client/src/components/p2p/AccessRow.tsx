import { useCallAccess } from "../../hooks/useCallAccess";

export default function AccessRow() {
  const { ios, prompt, status, open, t } = useCallAccess();
  if (!status || (ios && status === "granted")) return null;
  return (
    <div className="vs-section">
      <div className="vs-label">{t(ios ? "callMicTitle" : "fullScreenCalls")}</div>
      <div className="vs-desc">{t(ios ? (prompt ? "callMicDescription" : "callMicDenied") : status === "granted" ? "fullScreenCallsOn" : "fullScreenCallsOff")}</div>
      <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void open()}>
        {t(ios ? (prompt ? "callMicContinue" : "callMicSettings") : "fullScreenCallsSettings")}
      </button>
    </div>
  );
}
