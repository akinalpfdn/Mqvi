import { useEffect, useState } from "react";
import type { ThemeId } from "../../styles/themes";
import { infoIn, type Chats, type Target, type View } from "./chatsContext";
import type { InfoId } from "./infoChats";
import { isScene, sceneAt, settledAt, type Scene } from "./scenes";
import type { StoryPlan } from "./story";
import type { ScrolledStory } from "./useStory";

/** The conversations the visitor opens by hand. The story waits behind them where it was. */
export function useVisitorChats(plan: StoryPlan, { frame, index, skip }: ScrolledStory): Chats {
  const [view, setView] = useState<View | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<InfoId>>(new Set());
  const [tried, setTried] = useState<ThemeId | null>(null);
  const isAtList = frame.layout === "phone" && frame.phone === "chats";

  /** The story goes to where it has done what the visitor does. */
  const visit = (scene: Scene) => {
    const at = sceneAt(plan, index, scene);
    if (at === null) return;
    setView(null);
    skip(plan.startOf(at), settledAt(plan, at));
  };
  const go = (target: Target) => {
    if (target === "story") return view || !isAtList ? setView(null) : visit("phone-friend");
    if (target === "back") return setView(frame.layout === "app" || isAtList ? null : "list");
    if (target === "start") {
      setView(null);
      // At once: a smooth way back would play the whole story in reverse.
      return window.scrollTo({ top: 0, behavior: "instant" });
    }
    if (isScene(target)) return visit(target);
    setView(target);
    if (target !== "list") setSeen((ids) => new Set(ids).add(target));
  };

  useEffect(() => {
    if (!view) return;
    const close = () => setView(null);
    const press = (event: KeyboardEvent) => {
      // What is open over the conversation takes the key for itself.
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) close();
    };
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
