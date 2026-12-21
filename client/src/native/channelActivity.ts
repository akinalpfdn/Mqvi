import { isCapacitor } from "../utils/constants";

// Ephemeral proof shared only by the authenticated join and its native
// channel engine. Never store it with the reload mark or put it in a URL.
let current: { join: string; key: string } | undefined;

export function bindChannelActivity(join: string | null) {
  if (!join || !isCapacitor()) {
    current = undefined;
  } else if (current?.join !== join) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    current = { join, key: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
  }
}

export function channelActivityKey(join?: string | null) {
  if (join !== undefined && join !== current?.join) return undefined;
  return current?.key;
}
