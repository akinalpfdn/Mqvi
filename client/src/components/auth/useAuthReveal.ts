import { useLayoutEffect, useRef } from "react";
import { useAuthStore } from "../../stores/authStore";
import { isNativeApp } from "../../utils/constants";

const collapse = 150;
const flight = 290;
const reveal = 410;
const ballSize = 24;

// Reproduce only the outgoing layout. Never clone an input, including a revealed password.
function decoration(node: Node): Node {
  if (node instanceof HTMLInputElement) {
    const blank = document.createElement("span");
    blank.className = node.type === "checkbox" ? "auth-checkbox-space" : "auth-input";
    return blank;
  }
  const copy = node instanceof HTMLFormElement ? document.createElement("div") : node.cloneNode(false);
  if (copy instanceof Element) copy.removeAttribute("id");
  for (const child of node.childNodes) copy.appendChild(decoration(child));
  return copy;
}

// A hole in the outgoing wallpaper keeps the app and its portals out of the animation.
function opening(width: number, height: number, x: number, y: number, radius: number) {
  return `path(evenodd, "M0 0 H${width} V${height} H0 Z M${x - radius} ${y} a${radius} ${radius} 0 1 0 ${2 * radius} 0 a${radius} ${radius} 0 1 0 ${-2 * radius} 0 Z")`;
}

function play(button: HTMLButtonElement, owner: string) {
  const page = button.closest<HTMLElement>(".auth-page");
  const card = page?.querySelector<HTMLElement>(".auth-card");
  if (!page || !card || document.hidden || !button.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const source = button.getBoundingClientRect();
  const bounds = page.getBoundingClientRect();
  const panel = card.getBoundingClientRect();
  if (!source.width || !source.height || !bounds.height) return;

  const width = window.innerWidth;
  const height = window.innerHeight;
  const x = width / 2;
  const y = Math.max(80, bounds.top + ballSize);
  const radius = Math.ceil(Math.hypot(x, Math.max(y, height - y))) + 2;
  const start = opening(width, height, x, y, .01);
  if (!window.CSS?.supports?.("clip-path", start)) return;

  // A keyboard submission can originate from a field with the button below the visible area.
  const left = source.left + source.width / 2;
  const top = Math.max(bounds.top + source.height / 2,
    Math.min(source.top + source.height / 2, bounds.bottom - source.height / 2));
  const layer = document.createElement("div");
  layer.className = "auth-reveal";
  layer.style.setProperty("--ball-size", ballSize + "px");
  layer.setAttribute("aria-hidden", "true");
  const ghost = document.createElement("div");
  ghost.inert = true;
  ghost.className = "auth-page";
  if (page.dataset.compact) ghost.dataset.compact = page.dataset.compact;
  ghost.style.top = panel.top + "px";
  ghost.style.left = panel.left + "px";
  ghost.style.width = panel.width + "px";
  ghost.append(decoration(card));
  const ball = document.createElement("div");
  ball.className = "auth-ball";
  ball.style.left = left + "px";
  ball.style.top = top + "px";
  const ink = document.createElement("div");
  ink.className = "auth-ink";
  ink.style.left = x + "px";
  ink.style.top = y + "px";
  layer.append(ghost, ball, ink);

  const animations: Animation[] = [];
  // Zustand may invoke a new listener during the same successful login notification.
  const stopWatching = useAuthStore.subscribe((next) => {
    if (next.user?.id !== owner) clear();
  });
  function clear() {
    stopWatching();
    window.removeEventListener("resize", clear);
    document.removeEventListener("visibilitychange", clear);
    layer.remove();
    for (const animation of animations) {
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
    }
  }
  window.addEventListener("resize", clear);
  document.addEventListener("visibilitychange", clear);
  try {
    document.body.append(layer);
    const ease = "cubic-bezier(.4,0,.2,1)";
    const rise = `translate(${x - left}px,${y - top}px)`;
    const pause = collapse + flight;
    animations.push(ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: collapse, fill: "forwards" }));
    animations.push(ball.animate([
      { width: source.width + "px", height: source.height + "px", easing: ease },
      { width: ballSize + "px", height: ballSize + "px" },
    ], { duration: collapse, fill: "forwards" }));
    animations.push(ball.animate([
      { transform: "none", offset: 0 },
      { transform: "translateY(10px) scale(1.2,.8)", offset: .08 },
      { transform: "translateY(16px)", offset: .16, easing: "cubic-bezier(.25,.55,.55,1)" },
      { transform: rise, offset: 1 },
    ], { delay: collapse, duration: flight, fill: "forwards" }));
    animations.push(ink.animate([
      { visibility: "visible", transform: "scale(1)" },
      { visibility: "visible", transform: `scale(${radius * 2 / ballSize})` },
    ], { delay: pause, duration: reveal, easing: ease, fill: "forwards" }));
    const finish = layer.animate([
      { clipPath: start }, { clipPath: opening(width, height, x, y, radius) },
    ], { delay: pause, duration: reveal, easing: ease, fill: "forwards" });
    animations.push(finish);
    finish.onfinish = finish.oncancel = clear;
  } catch {
    // A WebView without path interpolation must not interrupt the sign-in.
    clear();
  }
}

// The store publishes the authenticated user before the submit promise resolves.
// Capture the live button synchronously while its route and keyboard geometry still exist.
export function useAuthReveal() {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!isNativeApp()) return;
    return useAuthStore.subscribe((next, prev) => {
      if (button.current && prev.isLoading && !prev.user && !prev.accountDeleted &&
          next.user && !next.isLoading && next.isSessionConfirmed) {
        play(button.current, next.user.id);
      }
    });
  }, []);
  return button;
}
