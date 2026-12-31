import { VideoEdit } from "./videoEdit";

/** The one who wanted it stopped it. */
export class Stopped extends Error {
  constructor() { super("stopped"); }
}

/** The phone makes one video at a time and gives up an earlier one for a later. So they wait here, whoever they are for. */
let earlier: Promise<unknown> = Promise.resolve();

function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Stopped());
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/** Has the phone make something. `signal` stops this alone, whether it waits or runs, and `onPart` hears of nothing else. */
export function inTurn<T>(signal: AbortSignal, onPart: (part: number) => void, make: () => Promise<T>): Promise<T> {
  const before = earlier;
  const turn = (async () => {
    await unlessStopped(before, signal);
    const progress = await VideoEdit.addListener("videoProgress", ({ part }) => onPart(part));
    const stop = () => void VideoEdit.cancel().catch(() => {});
    try {
      if (signal.aborted) throw new Stopped();
      signal.addEventListener("abort", stop);
      return await make();
    } finally {
      signal.removeEventListener("abort", stop);
      void progress.remove().catch(() => {});
    }
  })();
  // Also when this one goes without having had its turn.
  earlier = Promise.allSettled([before, turn]);
  return turn;
}
