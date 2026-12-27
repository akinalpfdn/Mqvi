/**
 * What one change does to a conversation's rows. Each is safe to apply twice and returns the same
 * array when it changes nothing, so an event already covered by a page or the feed is harmless.
 */
import type { DMMessage, Message, ReactionGroup } from "../../types";
import { keepClientNonce, keepReadText } from "../../utils/messageSync";
import { fullerCopy } from "./messageUtils";
import { liveMessages } from "./liveMessages";

export type SyncedMessage = Message | DMMessage;
export type Rows<T> = (rows: T[]) => T[];

/** The double and the blue tick of an own DM. */
const TICKS = ["delivered", "read"] as const;
type Ticks = Partial<Record<(typeof TICKS)[number], boolean>>;

/** `next` with the ticks the held copy has and `lost` says it is missing. */
function withTicks<T extends SyncedMessage>(held: T, next: T, lost: (tick: boolean | undefined) => boolean): T {
  const kept: Ticks = {};
  for (const tick of TICKS) if ((held as Ticks)[tick] && lost((next as Ticks)[tick])) kept[tick] = true;
  return Object.keys(kept).length > 0 ? { ...next, ...kept } : next;
}

/** The edit event goes to both participants and says nothing about the ticks. */
const keepTicks = <T extends SyncedMessage>(held: T, next: T): T => withTicks(held, next, (tick) => tick === undefined);

function replaceRow<T extends SyncedMessage>(rows: T[], index: number, next: T): T[] {
  if (rows[index] === next) return rows;
  const copy = [...rows];
  copy[index] = next;
  return copy;
}

/** The send response and the echo both land here: the held copy gives way only to a fuller one. */
export function fuller<T extends SyncedMessage>(message: T): Rows<T> {
  return (rows) => {
    const index = rows.findIndex((m) => m.id === message.id);
    if (index < 0) return rows;
    const copy = fullerCopy(rows[index], message);
    if (!copy) return rows;
    return replaceRow(rows, index, withTicks(rows[index], copy, (tick) => !tick));
  };
}

/** `later`: messages known to come after it, already shown when it is announced late. */
export function appended<T extends SyncedMessage>(message: T, later: () => Set<string> = () => new Set()): Rows<T> {
  return (rows) => {
    if (rows.some((m) => m.id === message.id)) return fuller(message)(rows);
    liveMessages.add(message);
    const after = later();
    const at = after.size === 0 ? -1 : rows.findIndex((m) => after.has(m.id));
    return at < 0 ? [...rows, message] : [...rows.slice(0, at), message, ...rows.slice(at)];
  };
}

/** A live message on top of a page: the page's copy stays, under the nonce the event carried. */
export function appendedOnPage<T extends SyncedMessage>(message: T): Rows<T> {
  return (page) => {
    const rows = fuller(message)(page);
    const index = rows.findIndex((m) => m.id === message.id);
    return index < 0 ? [...rows, message] : replaceRow(rows, index, keepClientNonce(message, rows[index]));
  };
}

export function edited<T extends SyncedMessage>(message: T): Rows<T> {
  return (rows) => {
    const index = rows.findIndex((m) => m.id === message.id);
    if (index < 0) return rows;
    return replaceRow(rows, index, keepTicks(rows[index], keepClientNonce(rows[index], message)));
  };
}

/** Held rows in the copies of a page; what only one of the two has stays as it is. */
export function refreshed<T extends SyncedMessage>(page: T[]): Rows<T> {
  return (rows) => {
    const copies = new Map(keepReadText(rows, page).map((m) => [m.id, m]));
    return rows.map((held) => {
      const copy = copies.get(held.id);
      return copy ? keepTicks(held, keepClientNonce(held, copy)) : held;
    });
  };
}

export function removed<T extends SyncedMessage>(id: string): Rows<T> {
  return (rows) => {
    if (!rows.some((m) => m.id === id || m.reply_to_id === id)) return rows;
    return rows.filter((m) => m.id !== id).map((m) =>
      m.reply_to_id === id ? { ...m, referenced_message: { id, author: null, content: null } } : m);
  };
}

export function reacted<T extends SyncedMessage>(id: string, reactions: ReactionGroup[]): Rows<T> {
  return (rows) => {
    const index = rows.findIndex((m) => m.id === id);
    return index < 0 ? rows : replaceRow(rows, index, { ...rows[index], reactions });
  };
}

/** Only DM rows carry their pin mark; a channel keeps its pins in a list of their own. */
export function pinned(id: string, isPinned: boolean): Rows<DMMessage> {
  return (rows) => {
    const index = rows.findIndex((m) => m.id === id);
    return index < 0 || rows[index].is_pinned === isPinned ? rows : replaceRow(rows, index, { ...rows[index], is_pinned: isPinned });
  };
}

export function patchedAuthor<T extends SyncedMessage>(
  userId: string, patch: { display_name?: string | null; avatar_url?: string | null },
): Rows<T> {
  return (rows) => rows.some((m) => m.author?.id === userId)
    ? rows.map((m) => m.author?.id === userId ? { ...m, author: { ...m.author, ...patch } } : m)
    : rows;
}

/**
 * The feed's answer on top of the rows it was asked for. An edit of a row not held is of an older one.
 * `created` is every message since the position, in the server's order, which creation times alone do
 * not tell: they count whole seconds. `later` came after the answer was read.
 */
export function caughtUp<T extends SyncedMessage>(
  created: T[], changed: T[], deleted: string[], later: Set<string> = new Set(),
): Rows<T> {
  return (held) => {
    let rows = held;
    for (const id of deleted) rows = removed<T>(id)(rows);
    for (const message of [...keepReadText(rows, changed), ...created]) rows = edited(message)(rows);
    if (created.length === 0) return rows;
    const shown = new Map(rows.map((m) => [m.id, m]));
    const news = new Set(created.map((m) => m.id));
    const others = rows.filter((m) => !news.has(m.id));
    return [
      ...others.filter((m) => !later.has(m.id)),
      ...created.map((m) => shown.get(m.id) ?? m),
      ...others.filter((m) => later.has(m.id)),
    ].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  };
}
