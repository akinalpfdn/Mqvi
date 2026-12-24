import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

const REPO_URL = "https://github.com/akinalpfdn/Mqvi";

export default function WelcomeFooter() {
  const { t } = useTranslation("landing");
  return (
    <footer className="welcome-footer">
      <span>{t("footer_copy")}</span>
      <nav>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
        <Link to="/privacy">{t("footer_privacy")}</Link>
        <Link to="/terms">{t("footer_terms")}</Link>
      </nav>
    </footer>
  );
}
