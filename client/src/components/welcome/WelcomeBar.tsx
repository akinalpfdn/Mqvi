import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import DownloadButton from "./DownloadButton";
import LanguageButton from "./LanguageButton";

export default function WelcomeBar() {
  const { t } = useTranslation("welcome");
  return (
    <header className="welcome-bar">
      <div className="welcome-brand" data-fold><img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span></div>
      <div className="welcome-bar-end">
        <LanguageButton />
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <Link className="welcome-link" to="/register">{t("signUp")}</Link>
        <DownloadButton className="welcome-button welcome-button-small" />
      </div>
    </header>
  );
}
