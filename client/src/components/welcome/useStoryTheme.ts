import { useEffect, useRef, type RefObject } from "react";
import { applyPalette, THEMES, type ThemeId } from "../../styles/themes";

const THEME_FADE_MS = 400;
/** Fades the few large surfaces (welcome-motion.css). The app's "theme-transitioning" fades every element, and here two
 *  apps are drawn: on a slow machine that took the page from 60 to 20 frames a second. */
const FADING = "welcome-recolouring";

/** Only this page changes colour. The visitor's saved theme stays as it is. */
export function useStoryTheme(page: RefObject<HTMLElement | null>, theme: ThemeId): void {
  const painted = useRef<string | null>(null);
  useEffect(() => {
    const node = page.current;
    if (!node) return;
    const isFirst = painted.current === null;
    painted.current = theme;
    applyPalette(node, THEMES[theme]);
    if (isFirst) return;
    node.classList.add(FADING);
    const timer = setTimeout(() => node.classList.remove(FADING), THEME_FADE_MS);
    return () => {
      clearTimeout(timer);
      node.classList.remove(FADING);
    };
  }, [page, theme]);
}
