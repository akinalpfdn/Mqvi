import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { reducedMotion } from "../layout/useNavigationMotion";
import { OPENING, type Frame, type StoryPlan } from "./story";

/** The picture follows the scroll with this delay, so a wheel's steps become one movement. */
const FOLLOW_MS = 170;
/** Further than this in one step is a jump, and the picture jumps with it. */
const JUMP = 400;
/** How much of the story one window's height of scrolling plays. */
const SPEED = 1.5;
/** How long the friend's first line takes: nothing yet, typing, coming in. */
const OPENING_MS = [900, 1800, 350];

/** How far the page is through the picture shown now. It changes on every step of the scroll, without a render. */
export type Playhead = { readonly share: number; subscribe: (listener: () => void) => () => void };
export type Story = { frame: Frame; before: Frame; index: number; head: Playhead };
/** `skip` leaves out everything up to `from` and plays from there to `to`. */
export type ScrolledStory = Story & { skip: (from: number, to: number) => void };

/** The page's scroll position is the story's position, in both directions. */
export function useStory(section: RefObject<HTMLElement | null>, plan: StoryPlan): ScrolledStory {
  const [index, setIndex] = useState(0);
  const [{ head, moveTo }] = useState(createHead);
  const skipped = useRef<number | null>(null);

  useLayoutEffect(() => {
    const node = section.current;
    if (!node) return;
    const { rest: start, end } = plan;
    const positionNow = () => positionIn(node, plan);
    node.style.setProperty("--story-length", `${(end - start) / SPEED}`);
    let shownIndex = 0;
    const show = (position: number) => {
      const picture = plan.pictureAt(position);
      moveTo(reducedMotion() ? 1 : picture.share, () => {
        if (picture.index === shownIndex) return;
        shownIndex = picture.index;
        flushSync(() => setIndex(picture.index));
      });
    };

    let request = 0;
    let position = start;
    let openedFor = 0;
    let isOpening = scrolled(node) <= 0 && !reducedMotion();
    let last = performance.now();
    const step = (now: number) => {
      request = 0;
      const gone = Math.min(100, now - last);
      last = now;
      const target = positionNow();
      if (skipped.current !== null) {
        position = skipped.current;
        skipped.current = null;
        isOpening = false;
      }
      if (isOpening && target <= start) {
        openedFor += gone;
        position = openingAt(plan, openedFor);
        isOpening = position < start;
      } else {
        isOpening = false;
        const rest = target - position;
        position = reducedMotion() || Math.abs(rest) < 0.02 || Math.abs(rest) > JUMP ? target : position + rest * (1 - Math.exp(-gone / FOLLOW_MS));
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
    if (!isOpening) position = positionNow();
    wake();
    window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("resize", wake);
    return () => {
      cancelAnimationFrame(request);
      window.removeEventListener("scroll", wake);
      window.removeEventListener("resize", wake);
    };
  }, [section, plan, moveTo]);

  const skip = (from: number, to: number) => {
    if (!section.current) return;
    skipped.current = from;
    window.scrollTo({ top: scrollTopOf(section.current, plan, to), behavior: "instant" });
  };
  return { frame: plan.frames[index], before: plan.frames[Math.max(0, index - 1)], index, head, skip };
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

function openingAt({ rest, startOf }: StoryPlan, ms: number): number {
  let index = 0;
  let left = ms;
  while (index <= OPENING && left >= OPENING_MS[index]) left -= OPENING_MS[index++];
  if (index > OPENING) return rest;
  const from = startOf(index);
  const to = index === OPENING ? rest : startOf(index + 1);
  return from + ((to - from) * left) / OPENING_MS[index];
}

function scrolled(section: HTMLElement): number {
  const room = section.offsetHeight - window.innerHeight;
  return room <= 0 ? 0 : Math.min(1, Math.max(0, -section.getBoundingClientRect().top / room));
}

/** The story's position the page is scrolled to. */
export function positionIn(section: HTMLElement, { rest, end }: StoryPlan): number {
  return rest + scrolled(section) * (end - rest);
}

/** Where the page has to be scrolled to for a position of the story. */
export function scrollTopOf(section: HTMLElement, { rest, end }: StoryPlan, position: number): number {
  const room = section.offsetHeight - window.innerHeight;
  return window.scrollY + section.getBoundingClientRect().top + (room * (position - rest)) / (end - rest);
}
