import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { APP_STORE_URL, PLAY_STORE_URL } from "../../utils/detectOS";
import DownloadButton from "./DownloadButton";
import type { Story } from "./useStory";

/** The words beside the phone. While the app fills the page there are none. */
export default function WelcomeCopy({ story: { frame, before } }: { story: Story }) {
  const { t } = useTranslation("welcome");
  const isPhone = frame.layout === "phone";
  const isTurning = frame.isClosing && !before.isClosing;
  return (
    <div className="welcome-words" data-fold data-away={!isPhone}>
      {(!frame.isClosing || isTurning) && (
        <div className="welcome-copy" inert={!isPhone || frame.isClosing} data-fresh={isTurning ? "fade-out" : undefined}>
          <h2>{t("phone.title")}</h2>
          <p>{t("phone.text")}</p>
          <Stores />
        </div>
      )}
      {frame.isClosing && (
        <div className="welcome-copy" data-fresh={isTurning ? "fade-late" : undefined}>
          <h2>{t("join.title")}</h2>
          <p>{t("join.text")}</p>
          <div className="welcome-actions">
            <Link className="welcome-button" to="/register">{t("register")}</Link>
            <DownloadButton className="welcome-button welcome-button-quiet" />
          </div>
          <Stores />
        </div>
      )}
    </div>
  );
}

function Stores() {
  const { t } = useTranslation("landing");
  return (
    <div className="welcome-stores">
      <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">{t("hero_download_ios")}</a>
      <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">{t("hero_download_android")}</a>
    </div>
  );
}
