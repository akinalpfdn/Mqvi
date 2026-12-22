import { useLayoutEffect, useState, type RefObject } from "react";

export type SplitDirection = "vertical" | "horizontal";

/** Follow the available room (including an open chat) until the user picks a layout. */
export function useSplitDirection(ref: RefObject<HTMLElement | null>, active: boolean, override?: SplitDirection) {
  const [tall, setTall] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !active || override) return;
    const measure = () => setTall(el.clientWidth < el.clientHeight * 0.8);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, active, override]);

  return override ?? (tall ? "vertical" : "horizontal");
}
