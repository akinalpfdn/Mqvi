/** WelcomePage — the public first page on a computer. The page is the app itself: a friend writes to the visitor in it. */

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { applyPalette, THEMES } from "../../styles/themes";
import "../layout/PanelDrag.css";
import "../layout/SidebarTabs.css";
import DesktopApp from "./desktop/DesktopApp";
import Glyph from "./Glyph";
import Hand from "./Hand";
import PhoneApp from "./phone/PhoneApp";
import { chapterAt, LINES, OPENING, type LineId } from "./story";
import { useEntrances } from "./useEntrances";
import { scrollToChapter, useStory } from "./useStory";
import WelcomeBar from "./WelcomeBar";
import WelcomeCopy from "./WelcomeCopy";
import "./welcome.css";
import "./welcome-phone.css";
import "./welcome-stream.css";
import "./welcome-motion.css";

const THEME_FADE_MS = 400;
const REPO_URL = "https://github.com/akinalpfdn/Mqvi";

export default function WelcomePage() {
  const { t, i18n } = useTranslation("welcome");
  const page = useRef<HTMLElement>(null);
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const story = useStory(section);
  const { layout, theme } = story.frame;
  useEntrances(page, story);

  // Only this page changes colour. The visitor's saved theme stays as it is.
  const painted = useRef<string | null>(null);
  useEffect(() => {
    const node = page.current;
    if (!node) return;
    const isFirst = painted.current === null;
    painted.current = theme;
    applyPalette(node, THEMES[theme]);
    if (isFirst) return;
    node.classList.add("theme-transitioning");
    const timer = setTimeout(() => node.classList.remove("theme-transitioning"), THEME_FADE_MS);
    return () => {
      clearTimeout(timer);
      node.classList.remove("theme-transitioning");
    };
  }, [theme]);

  return (
    <main className="welcome" lang={i18n.language} ref={page}>
      <h1 className="welcome-unseen">{t("title")}</h1>
      <section className="welcome-story" ref={section}>
        <div className="welcome-stage" data-layout={layout} data-theme={theme} ref={stage}>
          <WelcomeBar chapter={chapterAt(story.index)}
            onChapter={(chapter) => section.current && scrollToChapter(section.current, chapter)} />
          <div className="welcome-body">
            <WelcomeCopy story={story} />
            <DesktopApp story={story} />
            <PhoneApp story={story} />
          </div>
          <Hand stage={stage} story={story} />
          <p className="welcome-scroll" data-shown={story.index === OPENING}><Glyph name="down" size={18} />{t("scroll")}</p>
        </div>
      </section>
      <ol className="welcome-unseen">
        {(Object.keys(LINES) as LineId[]).map((id) => (
          <li key={id}>{t(LINES[id])}: {t(`lines.${id}`)}</li>
        ))}
      </ol>
      <footer className="welcome-footer">
        <span>{t("landing:footer_copy")}</span>
        <nav>
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
          <Link to="/privacy">{t("landing:footer_privacy")}</Link>
          <Link to="/terms">{t("landing:footer_terms")}</Link>
        </nav>
      </footer>
    </main>
  );
}
