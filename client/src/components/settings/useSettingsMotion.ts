import { useCallback, useLayoutEffect, useRef } from "react";
import { isCapacitor } from "../../utils/constants";
import { reducedMotion } from "../layout/useNavigationMotion";

const enter = 380;
const exit = 260;
const cardSelector = ":scope > .settings-nav, :scope > .settings-panel";

// Keep the overlay stationary so clicks outside the moving cards cannot reach
// the chat. Fade the glass itself, since fading its parent cuts off the backdrop.
function animateSettings(overlay: HTMLElement, gear: HTMLElement) {
  const origin = gear.getBoundingClientRect();
  const cards = Array.from(overlay.querySelectorAll<HTMLElement>(cardSelector));
  if (!origin.width || !origin.height || !cards.length) return null;
  const bounds = cards.map((card) => card.getBoundingClientRect());
  const animations: Animation[] = [];
  for (const [i, card] of cards.entries()) {
    const x = origin.left + origin.width / 2 - bounds[i].left;
    const y = origin.top + origin.height / 2 - bounds[i].top;
    const transformOrigin = x + "px " + y + "px";
    animations.push(card.animate([
      { transformOrigin, transform: "scale(.035)", easing: "cubic-bezier(.18,.72,.26,1)" },
      { transformOrigin, transform: "scale(1.009)", offset: .68, easing: "ease-in-out" },
      { transformOrigin, transform: "scale(.997)", offset: .87, easing: "ease-out" },
      { transformOrigin, transform: "scale(1)" },
    ], enter));
    const surfaces = card.matches(".settings-nav") ? [card] : card.children;
    for (const surface of surfaces) {
      animations.push(surface.animate([
        { opacity: 0 }, { opacity: getComputedStyle(surface).opacity, offset: .58 },
      ], enter));
    }
  }
  const icon = gear.querySelector("svg");
  if (icon) animations.push(icon.animate([
    { transform: "rotate(0)" }, { transform: "rotate(40deg)", offset: .38 }, { transform: "rotate(0)" },
  ], enter));
  return { cards, animations };
}

export function useSettingsMotion(enabled: boolean, close: () => void) {
  const overlay = useRef<HTMLDivElement>(null);
  const dismiss = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const root = overlay.current;
    if (!enabled || !root || isCapacitor() || reducedMotion() || !root.animate) return;
    const gear = document.querySelector<HTMLElement>(".sidebar .ub-settings");
    if (!gear) return;
    const motion = animateSettings(root, gear);
    if (!motion) return;
    const { cards, animations } = motion;
    const lead = animations[0];

    // Only user dismissals play backwards. A forced store close (logout, routing)
    // always unmounts immediately, without a timer that could close a later view.
    let closing = false;
    dismiss.current = () => {
      if (closing) return;
      if (reducedMotion() || !lead.currentTime) return close();
      closing = true;
      for (const card of cards) card.inert = true;
      lead.onfinish = lead.oncancel = close;
      for (const animation of animations) {
        animation.effect?.updateTiming({ fill: "backwards" });
        animation.playbackRate = -enter / exit;
        animation.play();
      }
    };
    return () => {
      dismiss.current = null;
      lead.onfinish = lead.oncancel = null;
      for (const animation of animations) animation.cancel();
      if (closing) for (const card of cards) card.inert = false;
    };
  }, [enabled, close]);

  const requestClose = useCallback(() => (dismiss.current ?? close)(), [close]);
  return { overlay, requestClose };
}
