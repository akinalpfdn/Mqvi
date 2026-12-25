import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useChats } from "./chatsContext";
import { INFO_IDS, REPO_URL } from "./infoChats";

export default function WelcomeFooter() {
  const { t } = useTranslation("landing");
  const chats = useChats();
  return (
    <footer className="welcome-footer">
      <span>{t("footer_copy")}</span>
      <nav>
        {INFO_IDS.map((id) => (
          <button type="button" key={id} onClick={() => {
            // They open in the app, and that is at the top of the page.
            window.scrollTo({ top: 0, behavior: "instant" });
            chats?.go(id);
          }}>{t(`welcome:info.${id}.title`)}</button>
        ))}
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
        <Link to="/privacy">{t("footer_privacy")}</Link>
        <Link to="/terms">{t("footer_terms")}</Link>
      </nav>
    </footer>
  );
}
