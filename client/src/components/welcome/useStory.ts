import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { reducedMotion } from "../layout/useNavigationMotion";
import { END, FRAMES, landingOf, OPENING, pictureAt, REST, startOf, type Chapter, type Frame } from "./story";

/** The picture follows the scroll with this delay, so a wheel's steps become one movement. */
const FOLLOW_MS = 170;
/** How much of the story one window's height of scrolling plays. */
const SPEED = 1.5;
/** How long the friend's first line takes: nothing yet, typing, coming in. */
const OPENING_MS = [800, 1300, 350];

/** How far the page is through the picture shown now. It changes on every step of the scroll, without a render. */
export type Playhead = { readonly share: number; subscribe: (listener: () => void) => () => void };
export type Story = { frame: Frame; before: Frame; index: number; head: Playhead };

/** The page's scroll position is the story's position, in both directions. */
export function useStory(section: RefObject<HTMLElement | null>): Story {
  const [index, setIndex] = useState(0);
  const [{ head, moveTo }] = useState(createHead);

  useLayoutEffect(() => {
    const node = section.current;
    if (!node) return;
    node.style.setProperty("--story-length", `${(END - REST) / SPEED}`);
    let shownIndex = 0;
    const show = (position: number) => {
      const picture = pictureAt(position);
      moveTo(reducedMotion() ? 1 : picture.share, () => {
        if (picture.index === shownIndex) return;
        shownIndex = picture.index;
        flushSync(() => setIndex(picture.index));
      });
    };

    let request = 0;
    let position = REST;
    let openedFor = 0;
    let isOpening = scrolled(node) <= 0 && !reducedMotion();
    let last = performance.now();
    const step = (now: number) => {
      request = 0;
      const gone = Math.min(100, now - last);
      last = now;
      const target = REST + scrolled(node) * (END - REST);
      if (isOpening && target <= REST) {
        openedFor += gone;
        position = openingAt(openedFor);
        isOpening = position < REST;
      } else {
        isOpening = false;
        const rest = target - position;
        position = reducedMotion() || Math.abs(rest) < 0.02 ? target : position + rest * (1 - Math.exp(-gone / FOLLOW_MS));
      }
      show(position);
      if (isOpening || position !== target) request = requestAnimationFrame(step);
    };
    const wake = () => {
      if (request) return;
      last = performance.now();
      request = requestAnimationFrame(step);
    };
    // A reload in the middle opens there.
    if (!isOpening) position = REST + scrolled(node) * (END - REST);
    wake();
    window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("resize", wake);
    return () => {
      cancelAnimationFrame(request);
      window.removeEventListener("scroll", wake);
      window.removeEventListener("resize", wake);
    };
  }, [section, moveTo]);

  return { frame: FRAMES[index], before: FRAMES[Math.max(0, index - 1)], index, head };
}

function createHead() {
  const listeners = new Set<() => void>();
  let share = 0;
  const head: Playhead = {
    get share() { return share; },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  /** The new picture is drawn first, then everything that follows the share moves in it. */
  const moveTo = (next: number, draw: () => void) => {
    share = next;
    draw();
    listeners.forEach((listener) => listener());
  };
  return { head, moveTo };
}

function openingAt(ms: number): number {
  let index = 0;
  let left = ms;
  while (index <= OPENING && left >= OPENING_MS[index]) left -= OPENING_MS[index++];
  if (index > OPENING) return REST;
  const from = START_OF_OPENING[index];
  const to = START_OF_OPENING[index + 1];
  return from + ((to - from) * left) / OPENING_MS[index];
}
const START_OF_OPENING = [startOf(0), startOf(1), startOf(OPENING), REST];

function scrolled(section: HTMLElement): number {
  const room = section.offsetHeight - window.innerHeight;
  return room <= 0 ? 0 : Math.min(1, Math.max(0, -section.getBoundingClientRect().top / room));
}

/** Scrolls to where a chapter shows what it is about. */
export function scrollToChapter(section: HTMLElement, chapter: Chapter): void {
  const room = section.offsetHeight - window.innerHeight;
  const share = (landingOf(chapter) - REST) / (END - REST);
  window.scrollTo({ top: window.scrollY + section.getBoundingClientRect().top + room * share, behavior: reducedMotion() ? "auto" : "smooth" });
}
