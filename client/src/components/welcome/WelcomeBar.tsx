import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import Brand from "./Brand";
import DownloadButton from "./DownloadButton";
import LanguageButton from "./LanguageButton";

/** `hasApp` is while the drawn app is on the page: its own header carries the name then. */
export default function WelcomeBar({ hasApp }: { hasApp: boolean }) {
  const { t } = useTranslation("welcome");
  return (
    <header className="welcome-bar">
      <Brand isHidden={hasApp} />
      <div className="welcome-bar-end">
        <LanguageButton />
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <Link className="welcome-link" to="/register">{t("signUp")}</Link>
        <DownloadButton className="welcome-button welcome-button-small" />
      </div>
    </header>
  );
}
