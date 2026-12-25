import { useLayoutEffect, useRef } from "react";
import { easeInOut } from "./useEntrances";
import type { Playhead } from "./useStory";

/** Scrolls the settings down to the themes with the story. Returns the refs of the page that scrolls and of the
 *  heading it goes to. `page` is the settings page shown now. */
export function useThemesScroll(head: Playhead, atThemes: boolean, isScrolling: boolean, page: string | null) {
  const content = useRef<HTMLDivElement>(null);
  const themes = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const scroll = () => {
      const node = content.current;
      if (!node || !themes.current) return;
      const card = node.querySelector<HTMLElement>("[data-spot='new-theme']");
      // In a long list the theme that will be picked is further down than the heading.
      const end = Math.max(themes.current.offsetTop - 24, (card?.offsetTop ?? 0) - node.clientHeight * 0.6) - node.offsetTop;
      node.scrollTop = atThemes ? end * (isScrolling ? easeInOut(head.share) : 1) : 0;
    };
    scroll();
    return isScrolling ? head.subscribe(scroll) : undefined;
  }, [head, page, atThemes, isScrolling]);

  return { content, themes };
}
