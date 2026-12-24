import { useLayoutEffect, type RefObject } from "react";
import { ENTER_SHARE } from "./story";
import type { Story } from "./useStory";

/** The names of the movements in welcome-motion.css. */
export type Motion = "fade" | "rise" | "pop" | "side" | "list" | "bubble" | "track" | "page" | "sheet" | "room" | "split"
  | "fade-out" | "fade-late" | "pop-out" | "page-out" | "sheet-out" | "room-out" | "under-page" | "under-page-out" | "under-room" | "under-room-out";

/** Moves whatever is marked `data-fresh` with the scroll: `--p` runs from 0 to 1 while its picture is the current one.
 *  `data-fold` marks what takes part when the app folds into the phone. */
export function useEntrances(page: RefObject<HTMLElement | null>, { frame, before, index, head }: Story): void {
  const isPhone = frame.layout === "phone";
  const isFolding = isPhone && before.layout === "app";

  useLayoutEffect(() => {
    const node = page.current;
    if (!node) return;
    const fresh = node.querySelectorAll<HTMLElement>("[data-fresh]");
    const folding = node.querySelectorAll<HTMLElement>("[data-fold]");
    const move = () => {
      const share = Math.min(1, head.share / ENTER_SHARE);
      const entered = `${1 - (1 - share) ** 2}`;
      fresh.forEach((element) => element.style.setProperty("--p", entered));
      const fold = `${isFolding ? easeInOut(share) : Number(isPhone)}`;
      folding.forEach((element) => element.style.setProperty("--fold", fold));
    };
    move();
    const stop = head.subscribe(move);
    return () => {
      stop();
      fresh.forEach((element) => element.style.removeProperty("--p"));
    };
  }, [page, head, index, isPhone, isFolding]);
}

export const easeInOut = (share: number) => (share < 0.5 ? 2 * share * share : 1 - (2 - 2 * share) ** 2 / 2);
