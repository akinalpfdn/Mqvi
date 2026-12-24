import { useEffect, useRef, type RefObject } from "react";
import { applyPalette, THEMES, type ThemeId } from "../../styles/themes";

const THEME_FADE_MS = 400;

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
    node.classList.add("theme-transitioning");
    const timer = setTimeout(() => node.classList.remove("theme-transitioning"), THEME_FADE_MS);
    return () => {
      clearTimeout(timer);
      node.classList.remove("theme-transitioning");
    };
  }, [page, theme]);
}
