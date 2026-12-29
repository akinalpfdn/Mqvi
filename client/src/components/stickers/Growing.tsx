/** Growing — a long list that makes its first cells, and more as the user scrolls to the end of them. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNearView } from "./useNearView";

/** How many cells are made at a time. */
const PAGE = 90;

export default function Growing<T>({ items, children }: { items: T[]; children: (item: T, index: number) => ReactNode }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      {items.slice(0, shown).map(children)}
      {shown < items.length && <End key={shown} onNear={() => setShown((n) => n + PAGE)} />}
    </>
  );
}

function End({ onNear }: { onNear: () => void }) {
  const end = useRef<HTMLSpanElement>(null);
  const isNear = useNearView(end, false);
  const grow = useRef(onNear);
  useEffect(() => { if (isNear) grow.current(); }, [isNear]);
  return <span ref={end} className="sticker-grid-end" />;
}
