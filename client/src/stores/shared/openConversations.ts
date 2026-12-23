import { mapWithConcurrency } from "../../utils/concurrency";
import { useAuthStore } from "../authStore";
import { channelSync } from "../channelSync";
import { dmSync } from "../dmSync";
import { useDMStore } from "../dmStore";
import { useMessageStore } from "../messageStore";
import { getOpenConversations } from "../uiStore";

/** A server restart reconnects every client at once; without a bound each would send a request per tab. */
const CONCURRENCY = 4;

/**
 * The connection was interrupted or the app was away: there is no event replay, so anything may have
 * been missed. Conversations that are not open are read on their next visit.
 */
export function conversationsInterrupted() {
  channelSync.interrupted();
  dmSync.interrupted();
}

/**
 * Brings every open conversation up to date, for the account it began with; one that already is
 * costs nothing. Reading is not marking read: each kind decides itself what is on screen.
 */
export async function readOpenConversations(): Promise<void> {
  const owner = useAuthStore.getState().user?.id;
  await mapWithConcurrency(getOpenConversations(), CONCURRENCY, async ({ type, channelId, serverId }) => {
    if (useAuthStore.getState().user?.id !== owner) return;
    try {
      if (type === "text") await useMessageStore.getState().fetchMessages(channelId, serverId);
      else await useDMStore.getState().fetchMessages(channelId);
    } catch (err) {
      console.warn("[sync] open conversation failed", { channelId, err });
    }
  });
}
