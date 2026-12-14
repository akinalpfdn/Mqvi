import { useCallback, useLayoutEffect, type RefObject } from "react";

export type ProfileSource = HTMLElement | RefObject<HTMLElement | null>;

const flights = new WeakMap<HTMLElement, () => void>();

function fly(source: ProfileSource | undefined, card: RefObject<HTMLElement | null>, returning: boolean) {
  const anchor = source instanceof HTMLElement ? source : source?.current;
  const origin = anchor?.querySelector<HTMLElement>(".avatar");
  const avatar = card.current?.querySelector<HTMLElement>(".mc-avatar-ring .avatar");
  if (!origin?.isConnected || !avatar?.animate) return;
  flights.get(origin)?.();
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const a = origin.getBoundingClientRect();
  const b = avatar.getBoundingClientRect();
  if (!a.width || !b.width || a.bottom <= 0 || a.top >= innerHeight || a.right <= 0 || a.left >= innerWidth) return;
  const sheet = avatar.closest(".mobile-bottom-sheet");
  const transform = sheet && getComputedStyle(sheet).transform;
  // The mounted sheet is still below the viewport on its first frame.
  const dy = !returning && transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0;
  if (returning && (b.top >= innerHeight || b.bottom <= 0)) return;

  const floating = avatar.cloneNode(true) as HTMLElement;
  floating.classList.add("profile-flight");
  floating.setAttribute("aria-hidden", "true");
  document.body.append(floating);
  const from = `translate(${a.left}px,${a.top}px) scale(${a.width / b.width})`;
  const to = `translate(${b.left}px,${b.top - dy}px) scale(1)`;
  const arc = `translate(${(a.left + b.left) / 2 + 22}px,${(a.top + b.top - dy) / 2}px) scale(${(1 + a.width / b.width) / 2})`;
  const animation = floating.animate({ transform: [from, arc, to] }, {
    direction: returning ? "reverse" : "normal", duration: returning ? 235 : 320,
    easing: "cubic-bezier(.3,.1,.22,1)", fill: "both",
  });
  origin.classList.add("profile-in-transit");
  avatar.classList.add("profile-in-transit");
  const clear = () => {
    if (flights.get(origin) !== clear) return;
    flights.delete(origin);
    origin.classList.remove("profile-in-transit");
    avatar.classList.remove("profile-in-transit");
    floating.remove();
    animation.onfinish = animation.oncancel = null;
    animation.cancel();
  };
  flights.set(origin, clear);
  animation.onfinish = animation.oncancel = clear;
  return clear;
}

export function useProfileMotion(source: ProfileSource | undefined, card: RefObject<HTMLElement | null>, close: () => void) {
  useLayoutEffect(() => fly(source, card, false), [card, source]);
  return useCallback(() => {
    fly(source, card, true);
    close();
  }, [source, card, close]);
}
