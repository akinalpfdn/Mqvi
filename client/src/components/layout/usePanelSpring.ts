import { useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { sidebarWave } from "./sidebarWave";

const pop = [
  { transform: "scale(.06)", opacity: 0, easing: "cubic-bezier(.2,.7,.3,1)" },
  { transform: "scale(1.018)", opacity: 1, offset: .65, easing: "ease-in-out" },
  { transform: "scale(.995)", opacity: 1, offset: .86, easing: "ease-out" },
  { transform: "scale(1)", opacity: 1 },
];

// Only manual desktop toggles animate. The store commits immediately, and the
// outgoing surface stays inert until the animation releases it.
export function usePanelSpring<T extends HTMLElement>(kind: "sidebar" | "members", open: boolean, enabled: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  const compact = useRef<T>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [target, setTarget] = useState<boolean | null>(null);
  const playing = enabled && !reduced && target === open;
  if (target !== null && !playing) setTarget(null);

  function start() {
    if (enabled && !reduced && typeof Element.prototype.animate === "function") setTarget(!open);
  }

  useLayoutEffect(() => {
    const surface = panel.current;
    const anchor = compact.current;
    if (!playing || !surface || !anchor) return;

    const rect = surface.getBoundingClientRect();
    const button = anchor.getBoundingClientRect();
    const animations: Animation[] = [];
    if (kind === "sidebar") {
      // Clipping or fading their parent creates a backdrop root. Animate
      // the glass itself so both cards can still sample the wallpaper.
      const cards = Array.from(surface.querySelectorAll<HTMLElement>(":scope > .app-panel"),
        (card) => ({ card, bounds: card.getBoundingClientRect() }));
      for (const { card, bounds } of cards) {
        animations.push(card.animate(sidebarWave(open, button.width, rect, bounds), {
          duration: 500, fill: "both",
        }));
      }
    } else {
      const x = button.left + button.width / 2 - rect.left;
      const y = button.top + button.height / 2 - rect.top;
      const frames = pop.map((frame) => ({ ...frame, transformOrigin: x + "px " + y + "px" }));
      animations.push(surface.animate(frames, {
        duration: 360, direction: open ? "normal" : "reverse", fill: "both",
      }));
    }
    const reveal = anchor.animate([
      { opacity: 0, transform: "scale(.96)" },
      { opacity: 1, transform: "scale(1)" },
    ], {
      duration: kind === "sidebar" ? 220 : 160,
      delay: open ? 0 : kind === "sidebar" ? 235 : 90,
      direction: open ? "reverse" : "normal", fill: "both",
    });

    const animation = animations[0] ?? reveal;
    let active = true;
    animation.onfinish = animation.oncancel = () => {
      if (active) setTarget(null);
    };
    return () => {
      active = false;
      animation.onfinish = animation.oncancel = null;
      for (const item of animations) item.cancel();
      reveal.cancel();
    };
  }, [kind, open, playing]);

  return { panel, compact, playing, start };
}
