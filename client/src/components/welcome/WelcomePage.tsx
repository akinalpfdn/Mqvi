/** WelcomePage — the public first page on a computer. The page is the app itself: a friend writes to the visitor in it. */

import { useRef } from "react";
import { useTranslation } from "react-i18next";
import "../layout/PanelDrag.css";
import "../layout/SidebarTabs.css";
import AboutText from "./AboutText";
import { ChatsContext } from "./chatsContext";
import DemoNotice from "./DemoNotice";
import DesktopApp from "./desktop/DesktopApp";
import { desktopStory } from "./desktopStory";
import Glyph from "./Glyph";
import Hand from "./Hand";
import PhoneApp from "./phone/PhoneApp";
import { OPENING } from "./story";
import Transcript from "./Transcript";
import { useAutoplay } from "./useAutoplay";
import { useEntrances } from "./useEntrances";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useStory } from "./useStory";
import { useStoryTheme } from "./useStoryTheme";
import WelcomeBar from "./WelcomeBar";
import WelcomeCopy from "./WelcomeCopy";
import WelcomeFooter from "./WelcomeFooter";
import { useVisitorChats } from "./useVisitorChats";
import "./welcome.css";
import "./welcome-phone.css";
import "./welcome-stream.css";
import "./welcome-motion.css";
import "./welcome-demo.css";
import "./welcome-info.css";

export default function WelcomePage() {
  const { t, i18n } = useTranslation("welcome");
  usePageTitle(t("seo.title"));
  const page = useRef<HTMLElement>(null);
  const section = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const story = useStory(section, desktopStory);
  const chats = useVisitorChats(desktopStory, story);
  useAutoplay(section, desktopStory);
  const { layout } = story.frame;
  useEntrances(page, story, "app");
  useStoryTheme(page, chats.theme);

  return (
    <ChatsContext value={chats}>
      <main className="welcome" lang={i18n.language} ref={page}>
        <h1 className="welcome-unseen">{t("title")}</h1>
        <section className="welcome-story" ref={section}>
          <div className="welcome-stage" data-layout={layout} data-theme={chats.theme} data-view={chats.view ?? undefined} ref={stage}>
            <WelcomeBar hasApp={layout === "app"} />
            <div className="welcome-body">
              <WelcomeCopy story={story} />
              <DesktopApp story={story} />
              <PhoneApp story={story} />
            </div>
            <Hand stage={stage} story={story} />
            <DemoNotice stage={stage} picture={story.index} />
            <p className="welcome-scroll" data-shown={story.index === OPENING}><Glyph name="down" size={18} />{t("scroll")}</p>
          </div>
        </section>
        <Transcript lines={desktopStory.lines} />
        <AboutText />
        <WelcomeFooter />
      </main>
    </ChatsContext>
  );
}
