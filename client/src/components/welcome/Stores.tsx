import { useTranslation } from "react-i18next";
import { APP_STORE_URL, PLAY_STORE_URL } from "../../utils/detectOS";

export default function Stores() {
  const { t } = useTranslation("landing");
  return (
    <div className="welcome-stores">
      <a href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">{t("hero_download_ios")}</a>
      <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer">{t("hero_download_android")}</a>
    </div>
  );
}
