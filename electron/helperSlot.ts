/**
 * helperSlot.ts — which game-capture helper is the live one.
 *
 * Starting one waits for its predecessor to leave, and a stop or another start can arrive meanwhile.
 * Each start therefore takes its turn before it waits: the later request always wins, and a start
 * that was overtaken can see it before it spawns a helper nobody would ever stop.
 */

export type HelperTurn<T> = {
  /** False once a later start or stop took over. Ask again after every await. */
  isCurrent(): boolean;
  /** Makes `helper` the live one, so a later start or stop ends it. */
  hold(helper: T): void;
  /** The helper is gone on its own. Ignored when overtaken: the live handle is then another's. */
  release(): void;
};

export type HelperSlot<T> = {
  /** Takes the turn, then waits for the helper it replaces to leave. */
  begin(): Promise<HelperTurn<T>>;
  /** Ends the live helper and overtakes a start that is still on its way. */
  stop(): Promise<void>;
  isLive(): boolean;
};

export function createHelperSlot<T>(end: (helper: T) => Promise<void>): HelperSlot<T> {
  let live: T | null = null;
  let latest = 0;

  async function endLive(): Promise<void> {
    const helper = live;
    live = null;
    if (helper !== null) await end(helper);
  }

  return {
    async begin() {
      const mine = ++latest;
      await endLive();
      const isCurrent = () => mine === latest;
      return {
        isCurrent,
        hold(helper) {
          live = helper;
        },
        release() {
          if (isCurrent()) live = null;
        },
      };
    },
    async stop() {
      latest++;
      await endLive();
    },
    isLive: () => live !== null,
  };
}
