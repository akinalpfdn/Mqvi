import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { desktopStory } from "./desktopStory";
import DownloadButton from "./DownloadButton";
import LanguageButton from "./LanguageButton";
import type { Chapter } from "./story";

type Props = { chapter: Chapter; onChapter: (chapter: Chapter) => void };

export default function WelcomeBar({ chapter, onChapter }: Props) {
  const { t } = useTranslation("welcome");

  return (
    <header className="welcome-bar">
      <div className="welcome-brand" data-fold><img src="/mqvi-icon-128.png" alt="" /><span>mqvi</span></div>
      <nav className="welcome-chapters" aria-label={t("chapterList")}>
        {desktopStory.chapters.map((id) => (
          <button type="button" key={id} aria-current={id === chapter ? "step" : undefined}
            onClick={() => onChapter(id)}>
            {t(`chapters.${id}`)}
          </button>
        ))}
      </nav>
      <div className="welcome-bar-end">
        <LanguageButton />
        <Link className="welcome-link" to="/login">{t("landing:nav_login")}</Link>
        <Link className="welcome-link" to="/register">{t("signUp")}</Link>
        <DownloadButton className="welcome-button welcome-button-small" />
      </div>
    </header>
  );
}
