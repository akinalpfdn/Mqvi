/**
 * Mention tokens as readable text, for the places that show a message on one line.
 *
 * Message bodies go through `renderContent` in Message.tsx, which turns `<@id>` into a styled span.
 * The one-line previews — reply preview, pinned list, search results — printed `content` raw, so a
 * message that mentioned someone showed `<@eb53a4c3ef218a18>` to the reader.
 *
 * They cannot just call `renderContent`: it also emits `<img>` for GIFs and `<a>` for links, which
 * breaks a single truncated line and puts a nested click target inside a row that is itself
 * clickable. Text is what a preview wants.
 *
 * Fallbacks match `renderContent` exactly (`@unknown-user`, `@unknown-role`) — a preview and the
 * message it previews must not disagree about who was mentioned.
 */

import { authorDisplayName } from "./deletedUser";

export type MentionMember = { id: string; username: string; display_name: string | null; deleted_at?: string | null };
type MentionRole = { id: string; name: string };

/** Same token shapes renderContent parses. Legacy bare `@name` needs no resolution — it is already
 *  readable — so it is deliberately not matched here. */
const MENTION_TOKEN = /<@(&?)([a-z0-9]+)>/gi;

/** Where a readable text holds a mention, and the token it stands for. */
export type MentionRange = { start: number; end: number; token: string };

/** The text with names for the tokens, and where each one ended up. */
export function readableMentions(
  text: string,
  members: readonly MentionMember[],
  roles: readonly MentionRole[]
): { text: string; mentions: MentionRange[] } {
  // Cheap out before building the lookup maps: most messages mention nobody.
  if (!text.includes("<@")) return { text, mentions: [] };

  const memberById = new Map(members.map((m) => [m.id, m]));
  const roleById = new Map(roles.map((r) => [r.id, r.name]));
  const mentions: MentionRange[] = [];
  let readable = "";
  let from = 0;
  for (const { 0: token, 1: role, 2: id, index } of text.matchAll(MENTION_TOKEN)) {
    readable += text.slice(from, index);
    const start = readable.length;
    readable += `@${role ? roleById.get(id) ?? "unknown-role" : authorDisplayName(memberById.get(id), "unknown-user")}`;
    mentions.push({ start, end: readable.length, token });
    from = index + token.length;
  }
  return { text: readable + text.slice(from), mentions };
}

export function mentionsToText(text: string, members: readonly MentionMember[], roles: readonly MentionRole[]): string {
  return readableMentions(text, members, roles).text;
}

/** The mentions after an edit that left the cursor at `cursor`: moved along with the text, gone where it was changed. */
export function moveMentions(mentions: readonly MentionRange[], before: string, after: string, cursor: number): MentionRange[] {
  // What stands behind the cursor was not typed. That also places a letter typed next to an equal one.
  let tail = 0;
  const longestTail = Math.min(before.length, after.length - cursor);
  while (tail < longestTail && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  let start = 0;
  const longestStart = Math.min(before.length, after.length) - tail;
  while (start < longestStart && before[start] === after[start]) start++;
  const end = before.length - tail;
  const shift = after.length - before.length;
  return mentions.flatMap((m) => {
    if (m.end <= start) return [m];
    return m.start >= end ? [{ ...m, start: m.start + shift, end: m.end + shift }] : [];
  });
}

/** The text as it is stored: a token again wherever a mention stands. */
export function mentionsToTokens(text: string, mentions: readonly MentionRange[]): string {
  let stored = "";
  let from = 0;
  for (const { start, end, token } of [...mentions].sort((a, b) => a.start - b.start)) {
    stored += text.slice(from, start) + token;
    from = end;
  }
  return stored + text.slice(from);
}
