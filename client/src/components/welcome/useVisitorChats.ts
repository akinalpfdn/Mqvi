import { useEffect, useState, type RefObject } from "react";
import { reducedMotion } from "../layout/useNavigationMotion";
import type { ThemeId } from "../../styles/themes";
import { infoIn, type Chats, type Target, type View } from "./chatsContext";
import type { InfoId } from "./infoChats";
import type { StoryPlan } from "./story";
import { scrollTopOf, type Story } from "./useStory";

/** The conversations the visitor opens by hand. The story waits behind them where it was. */
export function useVisitorChats(section: RefObject<HTMLElement | null>, plan: StoryPlan, { frame, index }: Story): Chats {
  const [view, setView] = useState<View | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<InfoId>>(new Set());
  const [tried, setTried] = useState<ThemeId | null>(null);
  const isAtList = frame.layout === "phone" && frame.phone === "chats";

  /** In the story's own list the friend's row does what the story would do next. */
  const enterConversation = () => {
    const next = plan.frames.findIndex(({ phone }, at) => at > index && phone === "conversation");
    if (!section.current || next < 0) return;
    window.scrollTo({ top: scrollTopOf(section.current, plan, plan.startOf(next + 1)), behavior: reducedMotion() ? "instant" : "smooth" });
  };
  const go = (target: Target) => {
    if (target === "story") return view || !isAtList ? setView(null) : enterConversation();
    if (target === "back") return setView(frame.layout === "app" || isAtList ? null : "list");
    if (target === "start") {
      setView(null);
      // At once: a smooth way back would play the whole story in reverse.
      return window.scrollTo({ top: 0, behavior: "instant" });
    }
    setView(target);
    if (target !== "list") setSeen((ids) => new Set(ids).add(target));
  };

  useEffect(() => {
    if (!view) return;
    const close = () => setView(null);
    const press = (event: KeyboardEvent) => event.key === "Escape" && close();
    window.addEventListener("keydown", press);
    // The list is a stop on the way: scrolling goes on with the story. A conversation keeps the page still.
    if (view === "list") window.addEventListener("scroll", close, { passive: true });
    return () => {
      window.removeEventListener("keydown", press);
      window.removeEventListener("scroll", close);
    };
  }, [view]);

  // Back in the story its own theme returns: it has a scene about changing it.
  const theme = (infoIn(view) && tried) || frame.theme;
  return { view, seen, isFriendRead: frame.phone === "conversation", go, theme, tryTheme: setTried };
}
