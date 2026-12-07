/**
 * MicSilentRow — the call's mic stayed silent after being reopened (a headset taken out of the ears
 * and put back), with a reopen by hand. Laid out as GameShareRow; renders nothing otherwise.
 */

import { useTranslation } from "react-i18next";
import { useMicSilenceStore } from "../../stores/micSilenceStore";

function MicSilentRow() {
  const { t } = useTranslation("voice");
  const isSilent = useMicSilenceStore((s) => s.isSilent);
  const reconnect = useMicSilenceStore((s) => s.reconnect);

  if (!isSilent) return null;

  return (
    <div className="ub-game-row" role="status">
      <div className="ub-game-icon ub-game-icon-fallback ub-mic-silent-icon" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 1a4 4 0 0 0-4 4v6a4 4 0 0 0 8 0V5a4 4 0 0 0-4-4zM2.7 2.7a1 1 0 0 1 1.4 0l17 17a1 1 0 0 1-1.4 1.4L2.7 4.1a1 1 0 0 1 0-1.4zM6 10a1 1 0 0 0-2 0 8 8 0 0 0 7 7.9V21H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A8 8 0 0 0 20 10a1 1 0 1 0-2 0 6 6 0 0 1-9.7 4.7" />
        </svg>
      </div>

      <div className="ub-game-text">
        <span className="ub-game-label">{t("micSilentLabel")}</span>
        <span className="ub-game-name">{t("micSilent")}</span>
      </div>

      <button className="ub-game-btn" onClick={() => reconnect?.()} title={t("micReconnectHint")}>
        {t("micReconnect")}
      </button>
    </div>
  );
}

export default MicSilentRow;
