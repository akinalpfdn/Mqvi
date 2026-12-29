/**
 * Lets work start in a burst and then at a steady pace. Who asked last starts first: of a list that is scrolled, that is
 * what the user looks at. Whoever no longer needs it takes the ask back.
 */
export type Pacer = {
  /** Calls `start` now or when its turn comes. Returns the way to take it back. */
  ask: (start: () => void) => () => void;
};

export function createPacer(burst: number, perSecond: number): Pacer {
  const waiting = new Set<() => void>();
  let free = burst;
  let countedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function run() {
    const now = Date.now();
    // A clock set back must not stop the work for as long.
    free = Math.min(burst, free + Math.max(0, now - countedAt) * perSecond / 1000);
    countedAt = now;
    while (free >= 1 && waiting.size > 0) {
      const last = [...waiting].at(-1)!; // not empty: checked just above
      waiting.delete(last);
      free -= 1;
      last();
    }
    if (waiting.size > 0) timer ??= setTimeout(() => { timer = undefined; run(); }, Math.ceil((1 - free) / perSecond * 1000));
  }

  return {
    ask: (start) => {
      waiting.add(start);
      run();
      return () => { waiting.delete(start); };
    },
  };
}
