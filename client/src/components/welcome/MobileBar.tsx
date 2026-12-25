import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useChats } from "./chatsContext";
import DownloadButton from "./DownloadButton";
import LanguageButton from "./LanguageButton";

export default function MobileBar() {
  const { t } = useTranslation("welcome");
  const chats = useChats();
  return (
    <header className="welcome-bar">
      <button type="button" className="welcome-brand" aria-label={t("toStart")} onClick={() => chats?.go("start")}>
        <img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span>
      </button>
      <div className="welcome-bar-end">
        <LanguageButton />
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <DownloadButton isIcon className="welcome-button welcome-button-quiet welcome-button-small" />
        <Link className="welcome-button welcome-button-small" to="/register">{t("signUp")}</Link>
      </div>
    </header>
  );
}
