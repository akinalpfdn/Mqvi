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
export type MentionRole = { id: string; name: string };

/** Everyone a name in the text can stand for. */
export type Nameable = { members: readonly MentionMember[]; roles: readonly MentionRole[] };

/** Same token shapes renderContent parses. Legacy bare `@name` needs no resolution — it is already
 *  readable — so it is deliberately not matched here. */
const MENTION_TOKEN = /<@(&?)([a-z0-9]+)>/gi;

/** Who a picker was asked to mention. */
export type MentionSelection = { id: string; name: string; type: "user" | "role" };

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

/** A text being written, who it mentions, and the earlier texts an undo can bring back. */
export type MentionText = { text: string; mentions: MentionRange[]; before?: MentionText };

export const NOTHING_WRITTEN: MentionText = { text: "", mentions: [] };

/** Two texts as one, the second on a line of its own. */
export function joinWritten(first: MentionText, second: MentionText): MentionText {
  if (!first.text) return second;
  if (!second.text) return first;
  const shift = first.text.length + 1;
  return {
    text: `${first.text}\n${second.text}`,
    mentions: [...first.mentions, ...second.mentions.map((m) => ({ ...m, start: m.start + shift, end: m.end + shift }))],
  };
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

/** What an undo can return to. A text that mentioned nobody has nothing to bring back. */
const undoable = (written: MentionText) => (written.mentions.length ? written : written.before);

function holdsAll(held: readonly MentionRange[], wanted: readonly MentionRange[]) {
  const tokens = held.map((m) => m.token);
  return wanted.every(({ token }) => {
    const at = tokens.indexOf(token);
    if (at >= 0) tokens.splice(at, 1);
    return at >= 0;
  });
}

const WORD = "[\\p{L}\\p{M}\\p{N}_]+";
const STARTS_WITH_WORD = new RegExp(`^${WORD}`, "u");
const ONLY_A_WORD = new RegExp(`^${WORD}$`, "u");

/** The letters written straight after a mention, as in "@Ali" + "ye". */
const gluedTo = (text: string, mention: MentionRange) => STARTS_WITH_WORD.exec(text.slice(mention.end))?.[0] ?? "";

/** Whether the letters after a mention make its name someone else's: "@can" + "dan" where candan is another member. */
function namesAnother(name: string, glued: string, token: string, { members, roles }: Nameable) {
  const from = name.toLowerCase();
  const to = from + glued.toLowerCase();
  const reached = (other: string | null) => !!other && other.length > name.length && to.startsWith(other.toLowerCase());
  return members.some((m) => !m.deleted_at && token !== `<@${m.id}>` && (reached(m.username) || reached(m.display_name)))
    || roles.some((r) => token !== `<@&${r.id}>` && reached(r.name));
}

/** What an edit made of the text. `undone` for the field's own undo and redo. */
export type TextEdit = { text: string; cursor: number; undone?: boolean };

export function isUndo(event: Event): boolean {
  return event instanceof InputEvent && (event.inputType === "historyUndo" || event.inputType === "historyRedo");
}

/**
 * The written text after an edit. A mention stands while its name does. Only an undo brings back one that was lost: a
 * name written by hand may be meant for anyone, so it is offered in the picker and not guessed.
 */
export function editMentions(written: MentionText, { text, cursor, undone }: TextEdit, nameable: Nameable): MentionText {
  const before = undoable(written);
  const kept = written.mentions.flatMap((held) => moveMentions([held], written.text, text, cursor).filter((m) => {
    const glued = gluedTo(text, m);
    return !glued || glued === gluedTo(written.text, held) || !namesAnother(text.slice(m.start + 1, m.end), glued, m.token, nameable);
  }));
  // The same text can have named someone else before: who is still mentioned decides.
  let past = undone ? before : undefined;
  while (past && !(past.text === text && holdsAll(past.mentions, kept))) past = past.before;
  return { text, mentions: past?.mentions ?? kept, before };
}

/** Puts the picked name in place of what was typed from `start` to `cursor`. */
export function pickMention(written: MentionText, start: number, cursor: number, picked: MentionSelection) {
  const name = `@${picked.name}`;
  const end = start + name.length;
  const text = `${written.text.slice(0, start)}${name} ${written.text.slice(cursor)}`;
  const mention = { start, end, token: picked.type === "role" ? `<@&${picked.id}>` : `<@${picked.id}>` };
  // The picked name can take the place of a mention that was being written on.
  const others = written.mentions.filter((m) => m.end <= start || m.start >= cursor);
  const mentions = [...moveMentions(others, written.text, text, end + 1), mention];
  return { written: { text, mentions, before: undoable(written) }, cursor: end + 1 };
}

/** The name being typed at the cursor. A mention that stands is not, unless letters are being added to its name. */
export function mentionBeingTyped({ text, mentions }: MentionText, cursor: number): { start: number; query: string } | null {
  const typed = text.slice(0, cursor);
  const start = typed.lastIndexOf("@");
  if (start < 0) return null;
  const standing = mentions.find((m) => m.start === start);
  if (standing && !ONLY_A_WORD.test(typed.slice(standing.end))) return null;
  if (start > 0 && typed[start - 1] !== " " && typed[start - 1] !== "\n") return null;
  const query = typed.slice(start + 1);
  return query.includes("\n") ? null : { start, query };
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
