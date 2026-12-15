import { useLayoutEffect, useRef } from "react";

// openTab may focus a different split. Let the winning strip claim this click
// during layout, before its first paint. Never replay it on later navigation.
let pending: { channelId: string; row: HTMLElement; rect: DOMRect } | undefined;

export function prepareTabFlight(row: HTMLElement, channelId: string) {
  const source = { channelId, row, rect: row.getBoundingClientRect() };
  pending = source;
  requestAnimationFrame(() => {
    if (pending === source) pending = undefined;
  });
}

function revealTab(strip: HTMLElement, tab: HTMLElement) {
  const bounds = strip.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  const delta = rect.left < bounds.left ? rect.left - bounds.left
    : rect.right > bounds.right ? rect.right - bounds.right : 0;
  if (!delta) return rect;
  // Only scroll the tab strip, never a conversation or the whole workspace.
  strip.scrollLeft += delta;
  return tab.getBoundingClientRect();
}

export function useTabFlight(channelId: string | undefined) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pending || pending.channelId !== channelId || !strip.current) return;
    const { row, rect: from } = pending;
    pending = undefined;
    const tab = strip.current.querySelector<HTMLElement>(".panel-tab.active");
    if (!tab) return;
    const to = revealTab(strip.current, tab);
    if (!row.isConnected || !tab.animate || !from.width || !to.width ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    return fly(row, tab, strip.current, from, to);
  }, [channelId]);
  return strip;
}

function fly(row: HTMLElement, tab: HTMLElement, strip: HTMLElement, from: DOMRect, to: DOMRect) {
  const scrollLeft = strip.scrollLeft;
  const rowLabel = row.querySelector(".ch-tree-label")?.getBoundingClientRect();
  const tabLabel = tab.querySelector(".tab-label")?.getBoundingClientRect();
  const flight = document.createElement("div");
  flight.className = "tab-flight";
  flight.style.width = `${to.width}px`;
  flight.inert = true;
  flight.setAttribute("aria-hidden", "true");
  const source = row.cloneNode(true) as HTMLElement;
  const destination = tab.cloneNode(true) as HTMLElement;
  source.removeAttribute("data-tour");
  source.classList.add("active");
  source.style.width = `${from.width}px`;
  source.style.height = `${from.height}px`;
  flight.append(source, destination);
  document.body.append(flight);

  // Crop the whole row into a pill without squeezing its text or avatar.
  const timing = { duration: 360, easing: "cubic-bezier(.28,.08,.24,1)", fill: "both" } as const;
  const inset = Math.max(0, from.width - to.width);
  source.animate([
    { opacity: 1, clipPath: "inset(0 0 0 0 round 5px)" },
    { opacity: 1, offset: .32 },
    { opacity: 0, clipPath: `inset(0 ${inset}px 0 0 round var(--panel-radius))`, offset: .72 },
    { opacity: 0 },
  ], timing);
  // Align the name before the leading icon and close button crossfade in.
  if (rowLabel && tabLabel) {
    const shift = tabLabel.left - to.left - (rowLabel.left - from.left);
    source.querySelector(".ch-tree-label")?.animate([
      { transform: "translateX(0)" },
      { transform: `translateX(${shift}px)`, offset: .42 },
      { transform: `translateX(${shift}px)` },
    ], timing);
  }
  destination.animate({ opacity: [0, 0, 1, 1], offset: [0, .36, .74, 1] }, timing);
  const dx = to.left - from.left;
  const dy = to.top - from.top + (to.height - from.height) / 2;
  const lift = Math.min(36, Math.hypot(dx, dy) * .12);
  const path = [0, .25, .5, .75, 1].map((t) => ({
    transform: `translate3d(${from.left + dx * t}px,${from.top + from.height / 2 + dy * t - 4 * lift * t * (1 - t)}px,0)`,
    offset: t * .88,
  }));
  const end = `translate3d(${to.left}px,${to.top + to.height / 2}px,0)`;
  const motion = flight.animate([
    ...path,
    { transform: end + " scale(1.035)", offset: .94 },
    { transform: end },
  ], timing);
  tab.classList.add("tab-arriving");
  const listeners = new AbortController();
  const clear = () => {
    if (listeners.signal.aborted) return;
    listeners.abort();
    motion.onfinish = motion.oncancel = null;
    tab.classList.remove("tab-arriving");
    flight.remove();
  };
  // A drag or a manual scroll invalidates the measured landing spot.
  const { signal } = listeners;
  window.addEventListener("resize", clear, { signal });
  strip.addEventListener("pointerdown", clear, { signal });
  strip.addEventListener("scroll", () => {
    if (strip.scrollLeft !== scrollLeft) clear();
  }, { signal });
  motion.onfinish = motion.oncancel = clear;
  return clear;
}
