/**
 * The addresses of stored files run out, and no change log tells of a new one: only the messages read again have it.
 * Conversations on screen are read anew, the others when they are opened next.
 */

import { channelSync, HINT_SPREAD_MS } from "../channelSync";
import { dmSync } from "../dmSync";
import { useStickerStore } from "../stickerStore";

type Row = { sticker?: { id: string } | null };
type Renew = (concerns: (row: Row) => boolean, wait: number) => void;

/** Group threads hold their own rows while they are open. */
const threads = new Set<Renew>();

export function onLinksRenewed(renew: Renew): () => void {
  threads.add(renew);
  return () => { threads.delete(renew); };
}

const renewLinks: Renew = (concerns, wait) => {
  channelSync.renew(concerns, wait);
  dmSync.renew(concerns, wait);
  for (const renew of threads) renew(concerns, wait);
};

/** An admin put a sticker back, at a new address. Everybody hears of it at once, so the reads are spread over time. */
export function stickerPutBack(stickerId: string): void {
  useStickerStore.getState().putBack(stickerId);
  renewLinks((row) => row.sticker?.id === stickerId, Math.random() * HINT_SPREAD_MS);
}

/** Every picture of a conversation that was open for hours runs out together: one renewal is for all of them. */
const RENEW_EVERY_MS = 5 * 60_000;
let renewedAt = -Infinity;

/** A picture did not load. If its link ran out, trying again is no use without another one. */
export function linkRanOut(url: string): void {
  const until = Number(/[?&]exp=(\d+)/.exec(url)?.[1] ?? Infinity) * 1000;
  const now = Date.now();
  if (until > now || Math.abs(now - renewedAt) < RENEW_EVERY_MS) return;
  renewedAt = now;
  renewLinks(() => true, 0);
  useStickerStore.getState().load();
}
