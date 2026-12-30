import { useLayoutEffect, useState } from "react";
import type { Size } from "../../utils/photoEdit";

/** The room an element has, in CSS px. */
export function useBoxSize(el: HTMLElement | null): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}
