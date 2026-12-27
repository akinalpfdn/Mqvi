/** The ticks on an own DM: how far the other participant has received and read the conversation. */
import type { DMMessage, DMPeerMark } from "../../types";

export type Tick = "delivered" | "read";

/**
 * Whether a message sits at or before the mark, as far as the two alone can tell: a message of the mark's own second
 * may come after it.
 */
export function isCovered(message: Pick<DMMessage, "id" | "created_at">, mark: DMPeerMark | undefined) {
  return !!mark && (mark.message_id === message.id || Date.parse(message.created_at) < Date.parse(mark.created_at));
}

/** The tick on this account's messages up to the mark. */
export function ticked(mark: DMPeerMark, tick: Tick, me: string | undefined) {
  return (rows: DMMessage[]) => {
    const markIndex = rows.findIndex((m) => m.id === mark.message_id);
    let changed = false;
    const next = rows.map((m, i) => {
      if (m.user_id !== me || m[tick]) return m;
      // Held: everything up to it. Not held: strictly older only — a same-second message may
      // come after the mark, and the next page says for certain.
      const reached = markIndex !== -1 ? i <= markIndex : isCovered(m, mark);
      if (!reached) return m;
      changed = true;
      return { ...m, [tick]: true };
    });
    return changed ? next : rows;
  };
}
