/**
 * StreamFocusHint — the one-time offer, shown with the toasts when watching starts, to close the
 * side panels while a stream is watched (stores/streamFocusStore).
 */

import { useTranslation } from "react-i18next";
import { useStreamFocusStore } from "../../stores/streamFocusStore";

function StreamFocusHint() {
  const { t } = useTranslation("voice");
  const { t: tc } = useTranslation("common");
  const isVisible = useStreamFocusStore((s) => s.isHintVisible);
  const enableFromHint = useStreamFocusStore((s) => s.enableFromHint);
  const dismissHintForever = useStreamFocusStore((s) => s.dismissHintForever);
  const closeHint = useStreamFocusStore((s) => s.closeHint);

  if (!isVisible) return null;

  return (
    <div className="toast" role="status">
      <div className="toast-body">
        <div className="toast-title">{t("streamFocusHint")}</div>
        <div className="toast-message">{t("streamFocusHintSettings")}</div>
        <div className="stream-focus-hint-actions">
          <button type="button" className="ub-game-btn" onClick={enableFromHint}>
            {t("streamFocusEnable")}
          </button>
          <button type="button" className="stream-focus-hint-never" onClick={dismissHintForever}>
            {t("streamFocusNever")}
          </button>
        </div>
      </div>
      <button type="button" className="toast-close" onClick={closeHint} aria-label={tc("close")} title={tc("close")}>
        ✕
      </button>
    </div>
  );
}

export default StreamFocusHint;
