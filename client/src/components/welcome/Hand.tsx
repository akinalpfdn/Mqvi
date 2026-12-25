import { useLayoutEffect, useRef, type RefObject } from "react";
import DragCard from "./DragCard";
import type { Spot } from "./story";
import { easeInOut } from "./useEntrances";
import type { Story } from "./useStory";

type Point = { x: number; y: number };
/** From where the hand comes in when it was not on the screen, seen from its first target. */
const AWAY = { app: { x: 150, y: 110 }, phone: { x: -60, y: -60 } };

/** The visitor's hand on the drawn app: a mouse pointer on the computer, a fingertip on the phone.
 *  The scroll carries it from one spot to the next. */
export default function Hand({ stage, story }: { stage: RefObject<HTMLElement | null>; story: Story }) {
  const node = useRef<HTMLDivElement>(null);
  /** Where each spot was last seen, for the ones a press has taken away. */
  const seen = useRef(new Map<Spot, Point>());
  const { frame, before, head } = story;
  const { spot, layout } = frame;
  const isMoving = spot !== before.spot;

  useLayoutEffect(() => {
    const find = (name: Spot): Point | undefined => {
      const target = stage.current?.querySelector(`[data-spot="${name}"], #spot-${name}`)?.getBoundingClientRect();
      const home = stage.current?.getBoundingClientRect();
      if (target?.width && home) seen.current.set(name, { x: target.left + target.width / 2 - home.left, y: target.top + target.height / 2 - home.top });
      return seen.current.get(name);
    };
    const move = () => {
      if (!node.current) return;
      const to = spot && find(spot);
      node.current.style.opacity = to ? `${isMoving && !before.spot ? Math.min(1, head.share * 3) : 1}` : "0";
      if (!to) return;
      const from = (before.spot && find(before.spot)) || { x: to.x + AWAY[layout].x, y: to.y + AWAY[layout].y };
      const gone = isMoving ? easeInOut(Math.min(1, head.share / 0.9)) : 1;
      node.current.style.transform = `translate3d(${from.x + (to.x - from.x) * gone}px, ${from.y + (to.y - from.y) * gone}px, 0)`;
    };
    move();
    return head.subscribe(move);
  }, [stage, head, spot, layout, before.spot, isMoving]);

  return (
    <div ref={node} className="welcome-hand" data-pressed={frame.isPressed}>
      {layout === "phone" ? <span className="welcome-finger" /> : (
        <svg className="welcome-arrow" width="24" height="30" viewBox="0 0 24 30">
          <path d="M3 2v20.5l5-4.7 3.4 8 4-1.7-3.4-7.8H19z" />
        </svg>
      )}
      {frame.isDragging && <DragCard lines={frame.lines} />}
    </div>
  );
}
