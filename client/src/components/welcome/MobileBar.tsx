import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import DownloadButton from "./DownloadButton";
import LanguageButton from "./LanguageButton";

export default function MobileBar() {
  const { t } = useTranslation("welcome");
  return (
    <header className="welcome-bar">
      <div className="welcome-brand"><img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span></div>
      <div className="welcome-bar-end">
        <LanguageButton />
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <DownloadButton isIcon className="welcome-button welcome-button-quiet welcome-button-small" />
        <Link className="welcome-button welcome-button-small" to="/register">{t("signUp")}</Link>
      </div>
    </header>
  );
}
