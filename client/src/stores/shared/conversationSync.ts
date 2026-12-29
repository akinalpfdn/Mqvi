/**
 * The one owner of a conversation's message list, for DMs and channels alike. Nothing else writes
 * `messagesByChannel` or `arrivedByChannel`: the socket, the reads and the cache report here.
 *
 * It keeps one promise: the list holds everything from its oldest message up to `position` in the
 * server's change log. A change that does not follow the position means one before it was missed,
 * and the conversation stays behind until a read has filled the gap. A server without the log
 * sends no positions; then the newest page is read whenever something may have been missed.
 */
import { isTransientStatus, UPLOAD_ABORTED } from "../../api/client";
import type { APIResponse, ChangePosition, ChangesOf, PageOf, ReactionGroup } from "../../types";
import { DEFAULT_MESSAGE_LIMIT } from "../../utils/constants";
import { keepClientNonces, keepReadText, mergeLatestPage, resyncLimit, withFlag } from "../../utils/messageSync";
import { recoveryRetry } from "../../utils/recoveryRetry";
import {
  appended, appendedOnPage, caughtUp, edited, fuller, reacted, refreshed, removed, type Rows, type SyncedMessage,
} from "./rowChanges";

/** Two sends can be announced in the wrong order; this long is waited before calling it a gap. */
export const REORDER_MS = 250;

export type OlderPageResult = "loaded" | "skipped" | "failed";

export type SyncedLists<T> = {
  messagesByChannel: Record<string, T[]>;
  hasMoreByChannel: Record<string, boolean>;
  /** First page in flight, or waiting for its next try. */
  loadingByChannel: Record<string, true>;
  loadingMoreByChannel: Record<string, true>;
  /** Could not be brought up to date and nothing tries again by itself. */
  failedByChannel: Record<string, true>;
  /** The newest live messages of conversations whose history is not held. Not a history: there may be gaps. */
  arrivedByChannel: Record<string, T[]>;
};

export const emptyLists = {
  messagesByChannel: {}, hasMoreByChannel: {}, loadingByChannel: {}, loadingMoreByChannel: {}, failedByChannel: {},
  arrivedByChannel: {},
};

const MAX_ARRIVALS = 100;

/** Every row known of each conversation: its history, or what arrived while that is not held. */
export function knownRows<T>({ arrivedByChannel, messagesByChannel }: Pick<SyncedLists<T>, "arrivedByChannel" | "messagesByChannel">) {
  return { ...arrivedByChannel, ...messagesByChannel };
}

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

/** Notices edits and deletes while a read is being opened. */
type ReadWatch = { unchanged: (messageId: string) => boolean; close: () => void };

/** What a DM and a channel do differently. */
export type ConversationPort<T extends SyncedMessage> = {
  lists: () => SyncedLists<T>;
  write: (patch: (lists: SyncedLists<T>) => Partial<SyncedLists<T>>) => void;
  owner: () => string | undefined;
  isOpen: (id: string) => boolean;
  isOnScreen: (id: string) => boolean;
  readPage: (id: string, before: string | undefined, limit: number, signal?: AbortSignal) => Promise<APIResponse<PageOf<T>>>;
  readChanges: (id: string, after: number, signal: AbortSignal) => Promise<APIResponse<ChangesOf<T>>>;
  watch: {
    begin: (id: string, page: string) => ReadWatch;
    edit: (id: string, message: T) => void;
    remove: (id: string, messageId: string) => void;
    cancel: (id: string) => void;
  };
  /** Decrypts what needs it; undefined when `current` no longer holds. */
  open: (id: string, messages: T[], current: () => boolean, unchanged: (messageId: string) => boolean) => Promise<T[] | undefined>;
  /** The keys these messages need may still be loading. */
  mustWait: (messages: T[]) => boolean;
  /** The conversation is gone or access to it was lost. Ends in `forget`. */
  retire: (id: string) => void;
  /** False when something else says these rows are not up to date. */
  agrees: (id: string, rows: T[]) => boolean;
  /** Something else says the conversation has messages although none are held. */
  hasUnseen: (id: string) => boolean;
  /** A read brought the rows up to the server; what else shows the newest one can follow. Asked before `agrees`. */
  caughtUp: (id: string, rows: T[], deleted: string[]) => void;
  received: (id: string, rows: T[]) => void;
  /** For what else shows these messages, however the change became known. */
  edited: (id: string, messages: T[]) => void;
  deleted: (id: string, messageIds: string[]) => void;
  pinsChanged: (id: string) => void;
  /** Many readers get the same bulk hint at once; their reads are spread over this long. */
  hintSpreadMs: number;
};

type Change<T> = {
  seq?: number;
  prev?: number;
  /** The message it creates. */
  creates?: string;
  /** A bulk hint: the change itself has to be read. */
  hint?: true;
  apply: Rows<T>;
  /** On top of a page, where it differs from a live arrival. */
  replay?: Rows<T>;
  /** What is left to do when it is older than the rows. */
  late?: Rows<T>;
};
type Placed<T> = Change<T> & { seq: number };

type Read<T> = { live: boolean; changes: Change<T>[] };
type LatestRead<T> = Read<T> & { abort: AbortController; request: Promise<string[] | undefined> };
type Refresh<T> = Read<T> & { abort: AbortController };

type Conversation<T> = {
  /** Unknown until a page or the cache gives one. */
  position?: number;
  behind: boolean;
  /** Changes shown already although one before them is missing, by sequence. */
  ahead: Placed<T>[];
  /** Answers in a row that `agrees` turned down. */
  disputed: number;
  /** What the log does not cover may be old: author names and pictures, file links. */
  aged: boolean;
  latest?: LatestRead<T>;
  older?: Read<T>;
  refresh?: Refresh<T>;
  retry?: ReturnType<typeof recoveryRetry>;
  gap?: ReturnType<typeof setTimeout>;
};

const isPlaced = <T>(change: Change<T>): change is Placed<T> => change.seq !== undefined;
const bySeq = (a: { seq: number }, b: { seq: number }) => a.seq - b.seq;

/** Turned down twice, the position itself is in doubt and the next read has to be a page. */
const trustedPosition = <T>(held: Conversation<T>) => (held.disputed > 1 ? undefined : held.position);

/** The messages created after `seq`, of these changes. */
const createdAfter = <T>(changes: Change<T>[], seq: number) =>
  new Set(changes.filter(isPlaced).filter((c) => c.seq > seq).flatMap((c) => c.creates ?? []));

/**
 * The changes a read's answer does not cover yet, on top of it. The logged ones go in the log's
 * order; the others stay behind what they followed, or a mark would precede its message.
 */
function replayed<T>(rows: T[], changes: Change<T>[], covered: number | undefined): T[] {
  const placed = changes.filter(isPlaced).sort(bySeq);
  let next = 0;
  return changes.map((c) => (isPlaced(c) ? placed[next++] : c))
    .filter((c) => covered === undefined || !isPlaced(c) || c.seq > covered)
    .reduce((current, change) => onTop(change, covered !== undefined)(current), rows);
}

/** With a log, a message that comes without its place was created before the log begins. */
function onTop<T>(change: Change<T>, hasLog: boolean): Rows<T> {
  return (hasLog && !isPlaced(change) ? change.late : undefined) ?? change.replay ?? change.apply;
}

export function createConversationSync<T extends SyncedMessage>(port: ConversationPort<T>) {
  const conversations = new Map<string, Conversation<T>>();

  function conversation(id: string): Conversation<T> {
    let held = conversations.get(id);
    if (!held) conversations.set(id, held = { behind: false, ahead: [], disputed: 0, aged: false });
    return held;
  }

  const rowsOf = (id: string): T[] | undefined => port.lists().messagesByChannel[id];
  const arrivedOf = (id: string): T[] => port.lists().arrivedByChannel[id] ?? [];

  function show(id: string, rows: T[], hasMore?: boolean) {
    const lists = port.lists();
    if (rows === lists.messagesByChannel[id] && (hasMore === undefined || hasMore === lists.hasMoreByChannel[id])) return;
    port.write((held) => ({
      messagesByChannel: { ...held.messagesByChannel, [id]: rows },
      arrivedByChannel: without(held.arrivedByChannel, id),
      ...(hasMore === undefined ? {} : { hasMoreByChannel: { ...held.hasMoreByChannel, [id]: hasMore } }),
    }));
  }

  function arrive(id: string, change: Rows<T>) {
    const arrived = arrivedOf(id);
    const next = change(arrived);
    if (next === arrived) return;
    port.write((held) => ({ arrivedByChannel: { ...held.arrivedByChannel, [id]: next.slice(-MAX_ARRIVALS) } }));
  }

  function flag(name: "loadingByChannel" | "loadingMoreByChannel" | "failedByChannel", id: string, on: boolean) {
    if (!!port.lists()[name][id] === on) return;
    port.write((held) => ({ [name]: withFlag(held[name], id, on) }));
  }

  /** Everything held was deleted, and the conversation goes further back. */
  const ranOut = (id: string) => rowsOf(id)?.length === 0 && port.lists().hasMoreByChannel[id] === true;

  /** Something true to show: messages, or an empty conversation nothing contradicts. */
  function hasHistory(id: string) {
    const rows = rowsOf(id);
    return !!rows && (rows.length > 0 || (!port.hasUnseen(id) && !ranOut(id)));
  }

  function isBehind(id: string) {
    const held = conversations.get(id);
    return !!held && (held.behind || held.ahead.length > 0 || ranOut(id));
  }

  // ─── Stopping what runs ───

  function stopRetry(held: Conversation<T>) {
    held.retry?.cancel();
    held.retry = undefined;
  }

  function stopGap(held: Conversation<T>) {
    clearTimeout(held.gap);
    held.gap = undefined;
  }

  /** What it already decrypted is still stored: a ratchet key opens a message only once. */
  function dropLatest(held: Conversation<T>) {
    if (!held.latest) return;
    held.latest.live = false;
    held.latest.abort.abort();
    held.latest = undefined;
  }

  function dropRefresh(held: Conversation<T>) {
    if (!held.refresh) return;
    held.refresh.live = false;
    held.refresh.abort.abort();
    held.refresh = undefined;
  }

  function dropOlder(id: string, held: Conversation<T>) {
    if (!held.older) return;
    held.older.live = false;
    held.older = undefined;
    flag("loadingMoreByChannel", id, false);
  }

  /** The missing part is read when the conversation is looked at. Keeping the changes would grow forever. */
  function leaveBehind(held: Conversation<T>) {
    held.behind = true;
    held.ahead = [];
  }

  // ─── Live changes ───

  /** Moves the position over every shown change that now follows it. */
  function advance(held: Conversation<T>) {
    const { position } = held;
    if (position === undefined) {
      held.ahead = [];
      return;
    }
    let reached = position;
    const waiting = held.ahead.filter((c) => c.seq > position).sort(bySeq);
    while (waiting.length > 0 && (waiting[0].prev ?? Infinity) <= reached) {
      reached = Math.max(reached, waiting[0].seq);
      waiting.shift();
    }
    held.position = reached;
    held.ahead = waiting;
  }

  function lookAtGap(id: string, held: Conversation<T>) {
    if (held.ahead.length > 0) readSoon(id, held);
  }

  function readSoon(id: string, held: Conversation<T>) {
    // A running read and a pending retry both look again when they end.
    if (held.gap !== undefined || held.latest || held.retry) return;
    const spread = held.ahead.some((c) => c.hint) ? Math.random() * port.hintSpreadMs : 0;
    held.gap = setTimeout(() => {
      held.gap = undefined;
      if (conversations.get(id) !== held || (held.ahead.length === 0 && rowsOf(id))) return;
      if (port.isOnScreen(id)) void readLatest(id);
      else leaveBehind(held);
    }, REORDER_MS + spread);
  }

  function receive(id: string, change: Change<T>) {
    const held = conversations.get(id);
    held?.latest?.changes.push(change);
    // A new message is never part of an older page, nor of the rows a refresh looks up.
    if (!change.creates) {
      held?.older?.changes.push(change);
      held?.refresh?.changes.push(change);
    }
    const rows = rowsOf(id);
    // Nothing read yet: a live message is not the conversation's history.
    if (!rows) {
      arrive(id, change.apply);
      // A first read that gave up: the server can be reached again.
      if (held && port.isOnScreen(id)) readSoon(id, held);
      return;
    }
    apply(id, held, change, rows);
    // A running read and a pending retry fill it themselves.
    if (ranOut(id) && !held?.latest && !held?.retry && port.isOnScreen(id)) void readLatest(id);
  }

  function apply(id: string, held: Conversation<T> | undefined, change: Change<T>, rows: T[]) {
    if (!held || held.position === undefined) return show(id, change.apply(rows));
    // Without its place, a message was created before the log begins.
    if (!isPlaced(change)) return show(id, (change.late ?? change.apply)(rows));
    if (change.seq <= held.position) return show(id, change.late ? change.late(rows) : rows);
    held.ahead.push(change);
    // One announced late goes under those already shown after it.
    const next = held.ahead.filter((c) => c.seq >= change.seq).sort(bySeq).reduce((current, c) => c.apply(current), rows);
    // Behind, something unknown is missing: only a read can tell how far the rows are complete.
    if (!held.behind) advance(held);
    show(id, next);
    lookAtGap(id, held);
  }

  const placeOf = ({ change_seq, prev_seq }: ChangePosition) => ({ seq: change_seq, prev: prev_seq });

  // ─── Reading ───

  function failed(id: string, held: Conversation<T>, response: APIResponse) {
    if (response.httpStatus === 403 || response.httpStatus === 404) return port.retire(id);
    held.behind = true;
    const cancelled = response.code === UPLOAD_ABORTED;
    if (!cancelled && isTransientStatus(response.httpStatus) && retryLater(id, held)) return;
    stopRetry(held);
    leaveBehind(held);
    if (!cancelled && port.isOpen(id)) flag("failedByChannel", id, true);
  }

  /** One budget per cause, only for an open conversation. False when it is spent. */
  function retryLater(id: string, held: Conversation<T>): boolean {
    const owner = port.owner();
    if (owner && port.isOpen(id)) {
      held.retry ??= recoveryRetry();
      if (held.retry.schedule(() => {
        if (conversations.get(id) !== held) return;
        if (owner === port.owner() && port.isOpen(id)) return void readLatest(id);
        stopRetry(held);
        if (!held.latest) flag("loadingByChannel", id, false);
      })) return true;
    }
    stopRetry(held);
    return false;
  }

  /** `reached` is undefined for a server without the log. */
  function settle(
    id: string, held: Conversation<T>, read: Read<T>, rows: T[], reached: number | undefined,
    { hasMore, deleted = [] }: { hasMore?: boolean; deleted?: string[] } = {},
  ) {
    held.ahead = [...new Set([...held.ahead, ...read.changes.filter(isPlaced)])];
    held.position = reached;
    advance(held);
    show(id, rows, hasMore);
    port.caughtUp(id, rows, deleted);
    if (port.agrees(id, rows)) {
      held.behind = false;
      held.disputed = 0;
      stopRetry(held);
    } else {
      held.behind = true;
      held.disputed += 1;
      retryLater(id, held);
    }
    port.received(id, rows);
  }

  function readLatest(id: string): Promise<string[] | undefined> {
    const held = conversation(id);
    // Every caller joins the read in flight until a reconnect or a return to the app retires it.
    if (held.latest) return held.latest.request;
    stopGap(held);
    dropRefresh(held);
    const read: LatestRead<T> = {
      live: true, changes: [], abort: new AbortController(), request: Promise.resolve(undefined),
    };
    held.latest = read;
    flag("failedByChannel", id, false);
    if (!hasHistory(id)) flag("loadingByChannel", id, true);
    read.request = catchUp(id, held, read).catch((err: unknown) => {
      console.warn("[sync] read failed", err);
      if (read.live) failed(id, held, { success: false, httpStatus: 0 });
      return undefined;
    }).finally(() => {
      if (held.latest !== read) return;
      held.latest = undefined;
      if (!held.retry || hasHistory(id)) flag("loadingByChannel", id, false);
      lookAtGap(id, held);
      refresh(id);
    });
    return read.request;
  }

  /** Resolves with the ids the server confirmed. Costs at most one feed answer and one page. */
  async function catchUp(id: string, held: Conversation<T>, read: LatestRead<T>): Promise<string[] | undefined> {
    const owner = port.owner();
    const watch = port.watch.begin(id, "latest");
    const valid = () => read.live && owner === port.owner();
    const unchanged = (messageId: string) => owner === port.owner() && watch.unchanged(messageId);
    try {
      const from = trustedPosition(held);
      if (rowsOf(id) && !ranOut(id) && from !== undefined) {
        const res = await port.readChanges(id, from, read.abort.signal);
        if (!valid()) return;
        const answer = res.success ? res.data : undefined;
        // Whether the conversation is really gone is for the page to say: an older server has no feed.
        if (!answer && res.httpStatus !== 403 && res.httpStatus !== 404) return void failed(id, held, res);
        if (answer?.complete && !answer.has_more) {
          const confirmed = await applyChanges(id, held, read, answer, valid, unchanged);
          if (!valid() || !ranOut(id)) return confirmed;
        }
      }

      const res = await port.readPage(id, undefined, resyncLimit(rowsOf(id)?.length ?? 0), read.abort.signal);
      if (!valid()) return;
      if (!res.success || !res.data) return void failed(id, held, res);
      return await applyPage(id, held, read, res.data, valid, unchanged);
    } finally {
      watch.close();
    }
  }

  async function applyChanges(
    id: string, held: Conversation<T>, read: Read<T>, answer: ChangesOf<T>,
    valid: () => boolean, unchanged: (messageId: string) => boolean,
  ) {
    const created = answer.created ?? [];
    const raw = [...created, ...answer.edited];
    if (port.mustWait(raw)) return void leaveBehind(held);
    const opened = raw.length > 0 ? await port.open(id, raw, valid, unchanged) : [];
    if (!opened || !valid()) return;
    const news = opened.slice(0, created.length);
    const changed = opened.slice(created.length);
    // An older page still on its way was read before this answer.
    held.older?.changes.push({ seq: answer.seq, apply: caughtUp<T>([], changed, answer.deleted) });
    const rows = replayed(caughtUp(news, changed, answer.deleted, createdAfter(read.changes, answer.seq))(rowsOf(id) ?? []), read.changes, answer.seq);
    settle(id, held, read, rows, answer.seq, { deleted: answer.deleted });
    // The feed gives no position per message; each is as of the whole answer.
    if (changed.length > 0) port.edited(id, changed.map((message) => ({ ...message, change_seq: answer.seq })));
    if (answer.deleted.length > 0) port.deleted(id, answer.deleted);
    if (answer.pins_changed) port.pinsChanged(id);
    return rows.map((m) => m.id);
  }

  async function applyPage(
    id: string, held: Conversation<T>, read: Read<T>, page: PageOf<T>,
    valid: () => boolean, unchanged: (messageId: string) => boolean,
  ) {
    // Go sends a nil slice as null.
    const raw = page.messages ?? [];
    // Never put placeholders over readable history; the refill comes back once the keys are here.
    if (rowsOf(id)?.length && port.mustWait(raw)) return void leaveBehind(held);
    const opened = await port.open(id, raw, valid, unchanged);
    if (!opened || !valid()) return;
    const known = rowsOf(id);
    const previous = known ?? [];
    const shown = known ?? arrivedOf(id);
    const readable = keepClientNonces(shown, keepReadText(shown, opened));
    const ids = new Set(raw.map((m) => m.id));

    let rows: T[];
    // Nothing comes before an empty newest page, or it would be asked for forever.
    let hasMore = page.has_more && raw.length > 0;
    if (page.changes_seq !== undefined) {
      // The page says nothing about rows older than itself, so they go: kept, they could hide an
      // edit or a delete for good. An older page on its way belongs to those rows.
      dropOlder(id, held);
      rows = replayed(readable, read.changes, page.changes_seq);
    } else {
      // A live tail can overlap a full page although a gap separates it from the rows before it.
      // Older rows stay only if the page's oldest one was already held.
      const gap = page.has_more && readable.length > 0 && !previous.some((m) => m.id === readable[0].id);
      const merged = mergeLatestPage(gap ? [] : previous, readable, page.has_more === false);
      rows = replayed(merged.messages, read.changes, undefined);
      if (!merged.replaced) hasMore = port.lists().hasMoreByChannel[id] ?? hasMore;
    }
    // A page does not tell whether pins changed since the rows it replaces, or since a first try.
    const pinsInDoubt = !!known || held.behind;
    held.aged = false;
    settle(id, held, read, rows, page.changes_seq, { hasMore });
    if (pinsInDoubt) port.pinsChanged(id);
    return rows.filter((m) => ids.has(m.id)).map((m) => m.id);
  }

  /**
   * Reads the held rows again for what the log does not cover. The newest page does it, as far as it
   * reaches; it adds and removes nothing and moves no position. A failure is left for the next visit.
   */
  function refresh(id: string) {
    const held = conversations.get(id);
    if (!held?.aged || held.behind || held.latest || held.refresh || !rowsOf(id)?.length || !port.isOnScreen(id)) return;
    const read: Refresh<T> = { live: true, changes: [], abort: new AbortController() };
    held.refresh = read;
    readAgain(id, held, read)
      .catch((err: unknown) => console.warn("[sync] refresh failed", err))
      .finally(() => { if (held.refresh === read) held.refresh = undefined; });
  }

  async function readAgain(id: string, held: Conversation<T>, read: Refresh<T>) {
    const owner = port.owner();
    const watch = port.watch.begin(id, "refresh");
    const valid = () => read.live && owner === port.owner();
    try {
      const res = await port.readPage(id, undefined, resyncLimit(rowsOf(id)?.length ?? 0), read.abort.signal);
      const page = res.success ? res.data : undefined;
      if (!valid() || page?.changes_seq === undefined) return;
      const raw = page.messages ?? [];
      if (port.mustWait(raw)) return;
      const opened = await port.open(id, raw, valid, (messageId) => owner === port.owner() && watch.unchanged(messageId));
      const rows = rowsOf(id);
      if (!opened || !valid() || !rows) return;
      held.aged = false;
      show(id, replayed(refreshed(opened)(rows), read.changes, page.changes_seq));
    } finally {
      watch.close();
    }
  }

  async function readOlder(id: string): Promise<OlderPageResult> {
    const before = rowsOf(id)?.[0]?.id;
    const lists = port.lists();
    // Every scroll event near the top asks. One read at a time: a second one would prepend the same
    // page twice, and an encrypted page opens only once.
    if (!before || !lists.hasMoreByChannel[id] || lists.loadingMoreByChannel[id]) return "skipped";
    const held = conversation(id);
    const read: Read<T> = { live: true, changes: [] };
    held.older = read;
    flag("loadingMoreByChannel", id, true);
    const owner = port.owner();
    const watch = port.watch.begin(id, "older");
    const valid = () => read.live && owner === port.owner();
    const sameCursor = () => rowsOf(id)?.[0]?.id === before;
    try {
      const res = await port.readPage(id, before, DEFAULT_MESSAGE_LIMIT);
      if (!valid()) return "skipped";
      if (!res.success || !res.data) {
        // Access is about the whole conversation, even if its oldest message changed meanwhile.
        if (res.httpStatus === 403 || res.httpStatus === 404) {
          port.retire(id);
          return "skipped";
        }
        // A cancelled read must not invite the reader to try again.
        return sameCursor() && res.code !== UPLOAD_ABORTED ? "failed" : "skipped";
      }
      const page = res.data;
      if (page.cursor_missing) {
        // The oldest row held was deleted and this list has not heard of it.
        held.behind = true;
        void readLatest(id);
        return "skipped";
      }
      const opened = await port.open(id, page.messages ?? [], () => valid() && sameCursor(),
        (messageId) => owner === port.owner() && watch.unchanged(messageId));
      const rows = rowsOf(id);
      if (!opened || !valid() || !rows || !sameCursor()) return "skipped";
      show(id, [...replayed(opened, read.changes, page.changes_seq), ...rows], page.has_more);
      return "loaded";
    } finally {
      watch.close();
      if (held.older === read) dropOlder(id, held);
    }
  }

  return {
    // ─── Changes, as the socket and this device's own sends report them ───
    created(id: string, message: T) {
      const { change_seq: seq } = message;
      // While it is missing, everything after it waits in `ahead`.
      const later = () => createdAfter(seq === undefined ? [] : conversations.get(id)?.ahead ?? [], seq ?? 0);
      receive(id, {
        ...placeOf(message), creates: message.id,
        apply: appended(message, later), replay: appendedOnPage(message), late: fuller(message),
      });
    },
    edited(id: string, message: T) {
      port.watch.edit(id, message);
      port.edited(id, [message]);
      receive(id, { ...placeOf(message), apply: edited(message) });
    },
    removed(id: string, messageId: string, place: ChangePosition) {
      port.watch.remove(id, messageId);
      port.deleted(id, [messageId]);
      receive(id, { ...placeOf(place), apply: removed(messageId) });
    },
    reacted(id: string, messageId: string, reactions: ReactionGroup[], place: ChangePosition) {
      receive(id, { ...placeOf(place), apply: reacted(messageId, reactions) });
    },
    /** A logged change of a message; `apply` returns the same rows when it does not show in them. */
    changed(id: string, place: ChangePosition, apply: Rows<T>) {
      receive(id, { ...placeOf(place), apply });
    },
    /** Something shown on the rows that the change log does not know, in one conversation or in all. */
    decorate(id: string | null, apply: Rows<T>) {
      if (id !== null) return receive(id, { apply });
      for (const held of conversations.values()) {
        held.latest?.changes.push({ apply });
        held.older?.changes.push({ apply });
        held.refresh?.changes.push({ apply });
      }
      port.write((lists) => {
        const decorated = (held: Record<string, T[]>) => {
          const next: Record<string, T[]> = {};
          for (const [key, rows] of Object.entries(held)) next[key] = apply(rows);
          return Object.keys(next).some((key) => next[key] !== held[key]) ? next : held;
        };
        return {
          messagesByChannel: decorated(lists.messagesByChannel), arrivedByChannel: decorated(lists.arrivedByChannel),
        };
      });
    },
    /** Messages changed in bulk; only the position they reached is known. */
    hinted(id: string, seq: number) {
      receive(id, { seq, hint: true, apply: (rows) => rows });
    },

    // ─── Making a conversation current ───
    /** The one way in for a mount, an open tab, a retry by hand and the cache. */
    async makeCurrent(id: string): Promise<void> {
      if (isBehind(id) || !rowsOf(id)) await readLatest(id);
      else refresh(id);
    },
    /** Asks the server even if nothing seems missing. */
    readLatest,
    readOlder,
    /** Something other than a read says rows are missing. */
    markBehind(id: string) {
      conversation(id).behind = true;
    },
    isBehind,
    isRecovering(id: string) {
      const held = conversations.get(id);
      return !!held && (!!held.latest || !!held.retry);
    },
    /** The connection was interrupted or the app was away: anything may have been missed. */
    interrupted() {
      const lists = port.lists();
      for (const held of conversations.values()) {
        stopRetry(held);
        stopGap(held);
        dropLatest(held);
        dropRefresh(held);
        held.aged = true;
      }
      for (const id of new Set([...Object.keys(lists.messagesByChannel), ...Object.keys(lists.loadingByChannel)])) {
        leaveBehind(conversation(id));
        if (!port.isOpen(id)) flag("loadingByChannel", id, false);
      }
    },

    /**
     * What the log does not cover is old in the rows `concerns` picks. A conversation that has one is read again after
     * `wait` if it is on screen by then, else when it is opened next.
     */
    renew(concerns: (row: T) => boolean, wait: number) {
      for (const [id, held] of conversations) {
        if (!rowsOf(id)?.some(concerns)) continue;
        held.aged = true;
        setTimeout(() => {
          // A read that began before may have answered with what was old already.
          dropRefresh(held);
          held.aged = true;
          refresh(id);
        }, wait);
      }
    },

    // ─── Keeping and dropping ───
    /** Rows from the device cache, unverified. A list already held is newer. */
    restore(id: string, rows: T[], hasMore: boolean, position?: number) {
      if (rowsOf(id)) return;
      const held = conversation(id);
      held.position = position;
      held.behind = true;
      held.aged = true;
      show(id, arrivedOf(id).reduce((current, message) => appended(message)(current), rows), hasMore);
    },
    /** How far the held rows are complete; what is shown beyond it is asked for again. */
    position(id: string) {
      const held = conversations.get(id);
      return held && trustedPosition(held);
    },
    forget(id: string) {
      const held = conversations.get(id);
      if (held) {
        stopRetry(held);
        stopGap(held);
        dropLatest(held);
        dropRefresh(held);
        dropOlder(id, held);
        conversations.delete(id);
      }
      port.watch.cancel(id);
      port.write((lists) => ({
        messagesByChannel: without(lists.messagesByChannel, id),
        hasMoreByChannel: without(lists.hasMoreByChannel, id),
        arrivedByChannel: without(lists.arrivedByChannel, id),
        loadingByChannel: withFlag(lists.loadingByChannel, id, false),
        loadingMoreByChannel: withFlag(lists.loadingMoreByChannel, id, false),
        failedByChannel: withFlag(lists.failedByChannel, id, false),
      }));
    },
    /** Every list goes: the keys they were opened with changed, or the account signed out. */
    forgetAll() {
      for (const held of conversations.values()) {
        stopRetry(held);
        stopGap(held);
        dropLatest(held);
        dropRefresh(held);
        if (held.older) held.older.live = false;
      }
      conversations.clear();
      port.write(() => emptyLists);
    },
  };
}

export type ConversationSync<T extends SyncedMessage> = ReturnType<typeof createConversationSync<T>>;
