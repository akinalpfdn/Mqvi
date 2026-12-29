import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { linkRanOut } from "../../stores/shared/fileLinks";
import { useStickerStore } from "../../stores/stickerStore";
import { createPacer } from "../../utils/pacer";
import { useNearView } from "./useNearView";

/** What the server lets one address load is 200 at once, then 33 a second; avatars and files need their part of it. */
const pacer = createPacer(100, 25);
/** Loaded before in this session, so the browser has them: these need no turn. */
const loaded = new Set<string>();

/** Pauses after a failure. The browser does not say why it failed: a lost connection, a busy server or a picture that is gone. */
export const RETRY_MS = [1_000, 3_000, 10_000, 30_000];
/** From then on the user sees that it is missing, while the tries go on. */
const MISSING_AFTER = 2;
/** Every failed picture hears of the connection at the same moment. */
const RECONNECT_SPREAD_MS = 2_000;

/** `wait`: how long until the next try; null during one, Infinity after the last. */
type Load = { src: string; tries: number; failures: number; wait: number | null };
const fresh = (src: string): Load => ({ src, tries: 0, failures: 0, wait: null });

/**
 * When a picture is loaded: once it is near the view and has its turn, again after a failure, and again when the
 * connection comes back or the picture gets another address. One that only flew by is never asked for.
 */
export function usePictureLoad(box: RefObject<HTMLElement | null>, src: string, isMoving: boolean) {
  const [load, setLoad] = useState(() => fresh(src));
  const [turn, setTurn] = useState<string | null>(null);
  if (load.src !== src) setLoad(fresh(src));

  const attempt = `${load.tries} ${src}`;
  const isStarted = turn === attempt;
  // A moving one stops outside the view; a still one stays once it has started.
  const isNear = useNearView(box, isMoving || !isStarted);
  const { wait, failures } = load;

  // Before the paint, or what the browser has already would blink.
  useLayoutEffect(() => {
    if (!src || !isNear || isStarted || wait !== null) return;
    const start = () => setTurn(attempt);
    if (loaded.has(src)) return start();
    return pacer.ask(start);
  }, [src, isNear, isStarted, wait, attempt]);

  useEffect(() => {
    if (wait === null || wait === Infinity || !isNear) return;
    const timer = setTimeout(() => setLoad((held) => ({ ...held, wait: null })), wait);
    return () => clearTimeout(timer);
  }, [wait, isNear]);

  const hasFailed = failures > 0;
  useEffect(() => {
    if (!hasFailed) return;
    const again = () => setLoad((held) => held.wait === null ? held
      : { ...held, failures: Math.min(held.failures, MISSING_AFTER + 1), wait: Math.random() * RECONNECT_SPREAD_MS });
    window.addEventListener("online", again);
    const release = useStickerStore.subscribe((state, before) => { if (state.connections !== before.connections) again(); });
    return () => {
      window.removeEventListener("online", again);
      release();
    };
  }, [hasFailed]);

  return {
    /** Names the try: a new one needs a new element. */
    attempt,
    isShown: isStarted && (isNear || !isMoving),
    isMissing: !src || failures > MISSING_AFTER,
    onLoad: () => {
      loaded.add(src);
      if (hasFailed) setLoad((held) => ({ ...held, failures: 0 }));
    },
    onError: () => {
      loaded.delete(src);
      linkRanOut(src);
      setLoad((held) => {
        if (held.src !== src) return held;
        const pause = RETRY_MS[held.failures];
        return { src, tries: held.tries + 1, failures: held.failures + 1, wait: pause === undefined ? Infinity : pause * (0.5 + Math.random()) };
      });
    },
  };
}
