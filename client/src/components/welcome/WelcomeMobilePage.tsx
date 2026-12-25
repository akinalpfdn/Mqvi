/** WelcomeMobilePage — the public first page on a small screen. The story starts in the phone and goes on at the computer. */

import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import "../layout/PanelDrag.css";
import "../layout/SidebarTabs.css";
import AboutText from "./AboutText";
import Computer from "./Computer";
import { ChatsContext } from "./chatsContext";
import DemoNotice from "./DemoNotice";
import Glyph from "./Glyph";
import Hand from "./Hand";
import MobileBar from "./MobileBar";
import PhoneApp from "./phone/PhoneApp";
import { phoneStory } from "./phoneStory";
import Stores from "./Stores";
import { OPENING } from "./story";
import Transcript from "./Transcript";
import { useAutoplay } from "./useAutoplay";
import { useEntrances } from "./useEntrances";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useStory } from "./useStory";
import { useStoryTheme } from "./useStoryTheme";
import WelcomeFooter from "./WelcomeFooter";
import { useVisitorChats } from "./useVisitorChats";
import "./welcome.css";
import "./welcome-phone.css";
import "./welcome-stream.css";
import "./welcome-mobile.css";
import "./welcome-motion.css";
import "./welcome-demo.css";
import "./welcome-info.css";

export default function WelcomeMobilePage() {
  const { t, i18n } = useTranslation("welcome");
  usePageTitle(t("seo.title"));
  const page = useRef<HTMLElement>(null);
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const story = useStory(section, phoneStory);
  const chats = useVisitorChats(phoneStory, story);
  useAutoplay(section, phoneStory);
  const { frame, before } = story;
  useEntrances(page, story, "phone");
  useStoryTheme(page, chats.theme);
  const isWhole = frame.layout === "app" && before.camera === "whole";

  return (
    <ChatsContext value={chats}>
      <main className="welcome welcome-mobile" lang={i18n.language} ref={page}>
        <h1 className="welcome-unseen">{t("title")}</h1>
        <section className="welcome-story" ref={section}>
          <div className="welcome-stage" data-layout={frame.layout} data-theme={chats.theme} data-view={chats.view ?? undefined} ref={stage}>
            <MobileBar />
            <div className="welcome-body">
              <Computer story={story} />
              <div className="welcome-words" data-fold data-away={!isWhole} data-fresh={frame.camera !== before.camera ? "fade-out" : undefined}>
                <h2>{t("computer.title")}</h2>
                <p>{t("computer.text")}</p>
              </div>
              <PhoneApp isFull story={story} />
            </div>
            <Hand stage={stage} story={story} />
            <DemoNotice stage={stage} picture={story.index} />
            <p className="welcome-scroll" data-shown={story.index === OPENING}><Glyph name="down" size={18} />{t("scroll")}</p>
          </div>
        </section>
        <section className="welcome-join">
          <h2>{t("join.title")}</h2>
          <p>{t("join.text")}</p>
          <Link className="welcome-button" to="/register">{t("register")}</Link>
          <Stores />
        </section>
        <Transcript lines={phoneStory.lines} />
        <AboutText />
        <WelcomeFooter />
      </main>
    </ChatsContext>
  );
}
