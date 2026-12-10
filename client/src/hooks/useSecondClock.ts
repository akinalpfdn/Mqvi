/**
 * The current time in whole seconds, re-rendering once a second while `enabled`. Read through
 * useSyncExternalStore so render never calls Date.now() itself, and a re-render between ticks shows
 * the same second as the tick did.
 */

import { useSyncExternalStore } from "react";

function subscribeEverySecond(onTick: () => void): () => void {
  const id = window.setInterval(onTick, 1000);
  return () => window.clearInterval(id);
}

function subscribeNever(): () => void {
  return () => {};
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function useSecondClock(enabled: boolean): number {
  return useSyncExternalStore(enabled ? subscribeEverySecond : subscribeNever, nowSeconds);
}
