/**
 * useWheel — a vertical wheel of options under the finger: it follows a pull, carries on with a flick
 * and comes to rest on one option. Options may come and go while it moves; it stays on the same one.
 */

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { wheelIndex, wheelPull, wheelRest } from "../utils/wheel";

/** One option's height in px: a pull of this much moves the wheel by one. Also --slot in AudioRouteControl.css. */
export const WHEEL_SLOT = 52;
/** A finger that moved less than this has tapped. */
const TAP_SLOP = 6;
/** A finger that stays this long has not tapped either. */
const HOLD_MS = 450;
/** The click of a press comes this soon after it, if at all. */
const CLICK_WAIT_MS = 400;
/** Only the last moments of a pull say how fast it was let go. */
const FLICK_WINDOW_MS = 80;
/** How quickly a released wheel closes on its resting place. */
const GLIDE_MS = 70;

type Grab = { pointerId: number; y: number; position: number; pulled: boolean; trail: { at: number; position: number }[] };
type Motion = {
  ids: readonly string[];
  position: number;
  /** Set while it glides to rest. */
  target: number | null;
  /** The option the finger first took it from. */
  from: string;
  grab: Grab | null;
};

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function useWheel({ ids, restId, onPull, onRest }: {
  ids: readonly string[];
  /** What the middle shows while nobody moves the wheel. */
  restId: string;
  onPull: () => void;
  /** The wheel stopped on an option; `from` is where the finger took it. */
  onRest: (id: string, from: string) => void;
}) {
  /** Null at rest. */
  const [position, setPosition] = useState<number | null>(null);
  const motion = useRef<Motion | null>(null);
  const frame = useRef(0);
  const notTap = useRef(false);
  /** Until when a click still belongs to a press that was no tap. */
  const clickUntil = useRef(0);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rest = useEffectEvent(onRest);
  const pull = useEffectEvent(onPull);

  const stop = useCallback(() => {
    cancelAnimationFrame(frame.current);
    motion.current = null;
    setPosition(null);
  }, []);

  const finish = useEffectEvent(() => {
    const m = motion.current;
    if (!m || m.target === null) return;
    const id = m.ids[wheelIndex(m.target, m.ids.length)];
    stop();
    rest(id, m.from);
  });

  const glide = useEffectEvent(() => {
    cancelAnimationFrame(frame.current);
    if (reducedMotion()) return finish();
    let last = performance.now();
    const step = (now: number) => {
      const m = motion.current;
      if (!m || m.target === null) return;
      m.position += (m.target - m.position) * (1 - Math.exp(-Math.max(now - last, 0) / GLIDE_MS));
      last = now;
      if (Math.abs(m.target - m.position) < 0.01) return finish();
      setPosition(m.position);
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  });

  const move = useEffectEvent((event: PointerEvent) => {
    const m = motion.current;
    const grab = m?.grab;
    if (!m || !grab || event.pointerId !== grab.pointerId) return;
    if (!grab.pulled) {
      if (Math.abs(event.clientY - grab.y) < TAP_SLOP) return;
      clearTimeout(hold.current);
      notTap.current = true;
      pull();
    }
    // Counted from where the finger became a pull, so the wheel does not jump by the slop.
    const y = grab.pulled ? grab.y : event.clientY;
    m.position = wheelPull(grab.position + (y - event.clientY) / WHEEL_SLOT, m.ids.length);
    const trail = [...grab.trail.filter((p) => event.timeStamp - p.at < FLICK_WINDOW_MS), { at: event.timeStamp, position: m.position }];
    m.grab = { ...grab, y, pulled: true, trail };
    setPosition(m.position);
  });

  const release = useEffectEvent((event: PointerEvent) => {
    const m = motion.current;
    const grab = m?.grab;
    if (!m || !grab || event.pointerId !== grab.pointerId) return;
    m.grab = null;
    clearTimeout(hold.current);
    if (notTap.current) clickUntil.current = Date.now() + CLICK_WAIT_MS;
    // Taken by the system, or only touched while still.
    if (event.type === "pointercancel" || (!grab.pulled && position === null)) return stop();
    const recent = grab.trail.filter((p) => event.timeStamp - p.at < FLICK_WINDOW_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const velocity = first && last.at > first.at ? (last.position - first.position) / (last.at - first.at) : 0;
    m.target = wheelRest(m.position, velocity, m.ids.length);
    glide();
  });

  useEffect(() => {
    const onMove = (event: PointerEvent) => move(event);
    const onEnd = (event: PointerEvent) => release(event);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      cancelAnimationFrame(frame.current);
      clearTimeout(hold.current);
    };
  }, []);

  // Options came or went under a moving wheel: keep the one it is on, or give the movement up.
  const follow = useEffectEvent(() => {
    const m = motion.current;
    if (!m) return;
    const at = m.target ?? Math.round(m.position);
    const index = ids.indexOf(m.ids[wheelIndex(at, m.ids.length)]);
    if (index < 0) return stop();
    m.position += index - at;
    if (m.target !== null) m.target = index;
    if (m.grab) m.grab = { ...m.grab, position: m.grab.position + index - at, trail: [] };
    m.ids = ids;
    if (position !== null) setPosition(m.position);
  });
  const key = ids.join("\n");
  useLayoutEffect(() => follow(), [key]);

  /** With onHold, a finger that rests without pulling runs it, and its click is no tap. */
  function grabWheel(event: ReactPointerEvent, onHold?: () => void) {
    notTap.current = false;
    clickUntil.current = 0;
    if (event.button !== 0 || !event.isPrimary || motion.current?.grab) return;
    cancelAnimationFrame(frame.current);
    const m = motion.current;
    const at = m?.position ?? Math.max(0, ids.indexOf(restId));
    motion.current = {
      ids, position: at, target: null, from: m?.from ?? restId,
      grab: { pointerId: event.pointerId, y: event.clientY, position: at, pulled: false, trail: [] },
    };
    clearTimeout(hold.current);
    if (!onHold) return;
    hold.current = setTimeout(() => {
      notTap.current = true;
      onHold();
    }, HOLD_MS);
  }

  return {
    position: position ?? Math.max(0, ids.indexOf(restId)),
    isMoving: position !== null,
    grab: grabWheel,
    stop,
    /**
     * Whether this click ends a pull or a hold, so it is no tap. Asked once per click: the next one may
     * come from a screen reader, with no press before it.
     */
    endsPull: () => {
      const ends = Date.now() < clickUntil.current;
      clickUntil.current = 0;
      return ends;
    },
  };
}
