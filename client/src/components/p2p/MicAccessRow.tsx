import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { P2PCall } from "../../native/callNotifications";
import { useMicAccessStore } from "../../stores/micAccessStore";
import { useToastStore } from "../../stores/toastStore";

/** iOS asks for the microphone once ever. Whoever refused finds the way back here. */
export default function MicAccessRow() {
  const { t } = useTranslation("settings");
  const status = useMicAccessStore((s) => s.status);
  useEffect(() => { void useMicAccessStore.getState().refresh(); }, []);
  if (status !== "denied") return null;

  function handleOpen() {
    void P2PCall.openMicrophoneSettings().catch(() => useToastStore.getState().addToast("error", t("callMicError")));
  }

  return (
    <div className="vs-section">
      <div className="vs-label">{t("callMicTitle")}</div>
      <div className="vs-desc">{t("callMicDenied")}</div>
      <button type="button" className="settings-btn settings-btn-secondary" onClick={handleOpen}>
        {t("callMicSettings")}
      </button>
    </div>
  );
}
