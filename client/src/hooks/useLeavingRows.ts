import { useState } from "react";

type Row<T> = { item: T; leaving: boolean };

/** Rows of a list that keep those taken out of it, in their place, until `left` says their animation is over. */
export function useLeavingRows<T>(items: T[], id: (item: T) => string) {
  const [shown, setShown] = useState(() => ({ items, rows: items.map((item): Row<T> => ({ item, leaving: false })) }));

  let { rows } = shown;
  if (shown.items !== items) {
    const kept = new Set(items.map(id));
    rows = items.map((item) => ({ item, leaving: false }));
    shown.rows.forEach((row, i) => {
      if (kept.has(id(row.item))) return;
      const before = i > 0 ? id(shown.rows[i - 1].item) : undefined;
      rows.splice(rows.findIndex((other) => id(other.item) === before) + 1, 0, { item: row.item, leaving: true });
    });
    setShown({ items, rows });
  }

  function left(key: string) {
    setShown((s) => ({ ...s, rows: s.rows.filter((row) => !row.leaving || id(row.item) !== key) }));
  }
  return { rows, left };
}
