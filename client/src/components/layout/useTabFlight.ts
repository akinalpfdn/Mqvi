import { useLayoutEffect, useRef } from "react";
import { getOpenConversations } from "../../stores/uiStore";
import { beginChatEntrance } from "../../stores/shared/chatEntrance";

// openTab may focus a different split. Let the winning strip claim this click
// during layout, before its first paint. Never replay it on later navigation.
type FlightSource = { channelId: string; row: HTMLElement; rect: DOMRect; labelInset?: number; isNew: boolean };
let pending: FlightSource | undefined;

export function prepareTabFlight(row: HTMLElement, channelId: string) {
  const isNew = !getOpenConversations().some((tab) => tab.channelId === channelId);
  const rect = row.getBoundingClientRect();
  const label = row.querySelector(".ch-tree-label")?.getBoundingClientRect();
  const source = { channelId, row, rect, labelInset: label && label.left - rect.left, isNew };
  pending = source;
  requestAnimationFrame(() => {
    if (pending === source) pending = undefined;
  });
}

function measureLanding(strip: HTMLElement, tab: HTMLElement) {
  const bounds = strip.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  const label = tab.querySelector(".tab-label")?.getBoundingClientRect();
  const labelInset = label && label.left - rect.left;
  const delta = rect.left < bounds.left ? rect.left - bounds.left
    : rect.right > bounds.right ? rect.right - bounds.right : 0;
  if (!delta) return { rect, labelInset };
  // Only scroll the tab strip, never a conversation or the whole workspace.
  strip.scrollLeft += delta;
  return { rect: tab.getBoundingClientRect(), labelInset };
}

export function useTabFlight(channelId: string | undefined) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pending || pending.channelId !== channelId || !strip.current) return;
    const source = pending;
    pending = undefined;
    const tab = strip.current.querySelector<HTMLElement>(".panel-tab.active");
    if (!tab) return;
    // Read geometry before starting either animation. A transform on the chat
    // invalidates style and would otherwise force layout again for the labels.
    const landing = measureLanding(strip.current, tab);
    const { rect: to } = landing;
    if (!source.row.isConnected || !tab.animate || !source.rect.width || !to.width ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    return fly(source, tab, strip.current, landing);
  }, [channelId]);
  return strip;
}

// Both DMChat and ChatArea render directly below their own tab bar. Keep the
// header stationary and the message list mounted at its final layout size.
function expandChat(strip: HTMLElement, tab: DOMRect) {
  const chat = strip.closest(".panel-surface")?.querySelector<HTMLElement>(":scope > .chat-area");
  if (!chat) return;
  const bounds = chat.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const origin = `${tab.left + tab.width / 2 - bounds.left}px ${tab.top + tab.height / 2 - bounds.top}px`;
  const start = Math.min(.25, tab.width / bounds.width);
  return chat.animate([
    { transformOrigin: origin, transform: `scale(${start})`, opacity: 0, pointerEvents: "none", easing: "cubic-bezier(.2,.65,.24,1)" },
    { transformOrigin: origin, transform: "scale(1.012)", opacity: 1, pointerEvents: "auto", offset: .76, easing: "ease-in-out" },
    { transformOrigin: origin, transform: "scale(1)", opacity: 1 },
  ], { delay: 220, duration: 240, fill: "backwards" });
}

function fly(origin: FlightSource, tab: HTMLElement, strip: HTMLElement, landing: ReturnType<typeof measureLanding>) {
  const { row, rect: from } = origin;
  const { rect: to, labelInset } = landing;
  const scrollLeft = strip.scrollLeft;
  const entrance = origin.isNew ? expandChat(strip, to) : undefined;
  const reveal = entrance && beginChatEntrance(origin.channelId);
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
  if (origin.labelInset !== undefined && labelInset !== undefined) {
    const shift = labelInset - origin.labelInset;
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
  const land = () => {
    if (!flight.isConnected) return;
    motion.onfinish = motion.oncancel = null;
    tab.classList.remove("tab-arriving");
    flight.remove();
  };
  const clear = () => {
    if (listeners.signal.aborted) return;
    listeners.abort();
    land();
    if (entrance) {
      entrance.onfinish = entrance.oncancel = null;
      entrance.cancel();
      reveal?.();
    }
  };
  // A drag or a manual scroll invalidates the measured landing spot.
  const { signal } = listeners;
  window.addEventListener("resize", clear, { signal });
  strip.addEventListener("pointerdown", clear, { signal });
  strip.addEventListener("scroll", () => {
    if (strip.scrollLeft !== scrollLeft) clear();
  }, { signal });
  // The row lands at 360 ms, while the chat settles until 460 ms.
  motion.onfinish = entrance ? land : clear;
  motion.oncancel = clear;
  if (entrance) entrance.onfinish = entrance.oncancel = clear;
  return clear;
}
