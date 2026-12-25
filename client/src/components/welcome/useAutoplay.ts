import { useEffect, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { timelineOf } from "./autoplay";
import type { StoryPlan } from "./story";
import { positionIn, scrollTopOf } from "./useStory";

/** How long an untouched page waits before the story goes on by itself. */
const START_MS = 4000;
/** The same after the visitor did something, in either direction. */
const RESUME_MS = 7500;
/** Something the visitor has opened over the story. */
const BUSY = "[aria-modal='true'], dialog[open], .welcome-stage[data-view]:not([data-view='list'])";
/** Browsers round the scroll position. Further away than this, somebody else scrolled. */
const ROUNDING = 2;

/** Scrolls the page through the story while the visitor does nothing. Any touch, wheel, key or click takes it back at once. */
export function useAutoplay(section: RefObject<HTMLElement | null>, plan: StoryPlan): void {
  const { t } = useTranslation("welcome");

  useEffect(() => {
    const node = section.current;
    if (!node) return;
    const timeline = timelineOf(plan, (id) => t(`lines.${id}`));
    let pause = START_MS;
    let timer = 0;
    let request = 0;
    let isTouching = false;
    let top = 0;

    const play = () => {
      // The end of the story is the end of it: the page below is the visitor's.
      if (positionIn(node, plan) >= plan.end - 1) return;
      if (document.hidden || document.querySelector(BUSY)) return wait();
      let time = timeline.timeAt(positionIn(node, plan));
      let last = performance.now();
      const step = (now: number) => {
        time += Math.min(100, now - last);
        last = now;
        top = scrollTopOf(node, plan, timeline.positionAt(time));
        window.scrollTo({ top, behavior: "instant" });
        request = time < timeline.end ? requestAnimationFrame(step) : 0;
      };
      top = window.scrollY;
      request = requestAnimationFrame(step);
    };
    const stop = () => {
      clearTimeout(timer);
      cancelAnimationFrame(request);
      request = 0;
    };
    const wait = () => {
      stop();
      if (!isTouching) timer = window.setTimeout(play, pause);
    };
    const takeOver = () => {
      pause = RESUME_MS;
      wait();
    };
    const touch = (event: TouchEvent) => {
      isTouching = event.touches.length > 0;
      takeOver();
    };
    const scroll = () => {
      if (!request || Math.abs(window.scrollY - top) > ROUNDING) takeOver();
    };

    wait();
    const quiet = { passive: true, capture: true };
    const acts = ["wheel", "pointerdown", "keydown"] as const;
    const touches = ["touchstart", "touchend", "touchcancel"] as const;
    acts.forEach((name) => window.addEventListener(name, takeOver, quiet));
    touches.forEach((name) => window.addEventListener(name, touch, quiet));
    window.addEventListener("scroll", scroll, { passive: true });
    document.addEventListener("visibilitychange", wait);
    return () => {
      stop();
      acts.forEach((name) => window.removeEventListener(name, takeOver, quiet));
      touches.forEach((name) => window.removeEventListener(name, touch, quiet));
      window.removeEventListener("scroll", scroll);
      document.removeEventListener("visibilitychange", wait);
    };
  }, [section, plan, t]);
}
