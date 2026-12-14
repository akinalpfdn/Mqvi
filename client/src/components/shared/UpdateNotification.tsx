/** UpdateNotification — Auto-update banner with download progress and restart button. */

import { useTranslation } from "react-i18next";
import type { FC } from "react";

type Props = {
  status: "downloading" | "ready";
  version: string;
  progress: number;
  onRestart: () => void;
  onDismiss: () => void;
};

const UpdateNotification: FC<Props> = ({
  status,
  version,
  progress,
  onRestart,
  onDismiss,
}) => {
  const { t } = useTranslation("settings");

  return (
    <div className="update-notification">
      {status === "downloading" && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", maxWidth: 400 }}>
          <span>{t("updateDownloading", { version })}</span>
          <div className="update-notification-track">
            <div style={{ width: `${progress}%` }} />
          </div>
          <span style={{ fontSize: 13, minWidth: 36, textAlign: "right" }}>
            {progress}%
          </span>
        </div>
      )}

      {status === "ready" && (
        <>
          <span>{t("updateReady", { version })}</span>
          <button onClick={onRestart}>
            {t("updateRestart")}
          </button>
          <button onClick={onDismiss}>
            {t("updateLater")}
          </button>
        </>
      )}

    </div>
  );
};

export default UpdateNotification;
