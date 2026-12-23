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

const isDelivered = (m: SyncedMessage) => "delivered" in m && m.delivered === true;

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
    return replaceRow(rows, index, isDelivered(rows[index]) ? { ...copy, delivered: true } : copy);
  };
}

/** Two sends can be announced in the wrong order, and creation times only count whole seconds. */
function sentAfter(row: SyncedMessage, message: SyncedMessage) {
  return row.change_seq !== undefined && message.change_seq !== undefined && row.change_seq > message.change_seq &&
    Date.parse(row.created_at) >= Date.parse(message.created_at);
}

export function appended<T extends SyncedMessage>(message: T): Rows<T> {
  return (rows) => {
    if (rows.some((m) => m.id === message.id)) return fuller(message)(rows);
    liveMessages.add(message);
    let end = rows.length;
    while (end > 0 && sentAfter(rows[end - 1], message)) end--;
    return [...rows.slice(0, end), message, ...rows.slice(end)];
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
    const next = keepClientNonce(rows[index], message);
    // The edit event goes to both participants and says nothing about the double tick.
    const keepsTick = isDelivered(rows[index]) && !("delivered" in message && message.delivered !== undefined);
    return replaceRow(rows, index, keepsTick ? { ...next, delivered: true } : next);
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

/** The feed's answer on top of the rows it was asked for. An edit of a row not held is of an older one. */
export function caughtUp<T extends SyncedMessage>(created: T[], changed: T[], deleted: string[]): Rows<T> {
  return (held) => {
    let rows = held;
    for (const id of deleted) rows = removed<T>(id)(rows);
    for (const message of keepReadText(rows, changed)) rows = edited(message)(rows);
    const ids = new Set(rows.map((m) => m.id));
    const news = created.filter((m) => !ids.has(m.id));
    for (const message of created) if (ids.has(message.id)) rows = edited(message)(rows);
    if (news.length === 0) return rows;
    // Stable: rows of the same second keep the order they were shown in.
    return [...rows, ...news].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  };
}
