// Only messages appended by a send/WS create are live. Fetch, resync and disk hydration
// must never look like arrivals, even in an empty chat. No marker goes into the cache.
export const liveMessages = new WeakSet<{ id: string }>();
