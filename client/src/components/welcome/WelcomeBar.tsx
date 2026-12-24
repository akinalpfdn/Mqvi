import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { changeLanguage, resolveLanguage } from "../../i18n";
import DownloadButton from "./DownloadButton";
import { CHAPTERS, type Chapter } from "./story";

type Props = { chapter: Chapter; onChapter: (chapter: Chapter) => void };

export default function WelcomeBar({ chapter, onChapter }: Props) {
  const { t, i18n } = useTranslation("welcome");
  const language = resolveLanguage(i18n.language);

  return (
    <header className="welcome-bar">
      <div className="welcome-brand" data-fold><img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span></div>
      <nav className="welcome-chapters" aria-label={t("chapterList")}>
        {CHAPTERS.map((id) => (
          <button type="button" key={id} aria-current={id === chapter ? "step" : undefined}
            onClick={() => onChapter(id)}>
            {t(`chapters.${id}`)}
          </button>
        ))}
      </nav>
      <div className="welcome-bar-end">
        <button type="button" className="welcome-language" aria-label={t("changeLanguage")}
          onClick={() => changeLanguage(language === "tr" ? "en" : "tr")}>
          {language === "tr" ? "EN" : "TR"}
        </button>
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <Link className="welcome-link" to="/register">{t("signUp")}</Link>
        <DownloadButton className="welcome-button welcome-button-small" />
      </div>
    </header>
  );
}
