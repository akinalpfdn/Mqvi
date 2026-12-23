import { mapWithConcurrency } from "../../utils/concurrency";
import { useAuthStore } from "../authStore";
import { getOpenConversations, type OpenConversation } from "../uiStore";

/** A server restart reconnects every client at once; without a bound each would send a request per tab. */
const CONCURRENCY = 4;

/** Visits every open conversation, for the account it began with. One that fails does not cost the others. */
export async function forEachOpenConversation(visit: (open: OpenConversation) => Promise<unknown>): Promise<void> {
  const owner = useAuthStore.getState().user?.id;
  await mapWithConcurrency(getOpenConversations(), CONCURRENCY, async (open) => {
    if (useAuthStore.getState().user?.id !== owner) return;
    try {
      await visit(open);
    } catch (err) {
      console.warn("[sync] open conversation failed", { channelId: open.channelId, err });
    }
  });
}
