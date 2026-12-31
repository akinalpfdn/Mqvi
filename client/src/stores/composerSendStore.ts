/**
 * What was sent from a message field and is not out yet, by conversation (its draftKey). A send owns its text, files and
 * reply from the moment it is made: the field is free for the next message, and one goes after the other. What does not go
 * comes back, to the field that is open or else to where the conversation keeps its draft and its photos.
 *
 * Channels and DMs hand theirs to the outbox at once; groups and voice chats have none, so there one can wait here long.
 */

import { create } from "zustand";
import type { UploadOptions } from "../api/client";
import type { ChatMessage } from "../hooks/useChatContext";
import type { UploadProgress } from "../hooks/useUploadProgress";
import { discardVideos } from "../native/videoEdit";
import { joinWritten, mentionsToTokens, NOTHING_WRITTEN, type MentionText } from "../utils/mentions";
import { releaseNativeFile } from "../utils/nativePicker";
import { isUntouched } from "../utils/photoEdit";
import { randomId } from "../utils/randomId";
import { useMobileStore } from "./mobileStore";
import { discardSession, usePhotoSessionStore, type PhotoItem, type PhotoSession } from "./photoSessionStore";

export type ComposerSend = {
  id: number;
  /** The server stores a message once for it, however often it is sent. */
  nonce: string;
  /** As it stood in the field. */
  written: MentionText;
  files: File[];
  reply: ChatMessage | null;
  /** From the photo editor, with what was done to them, and which picture each file was made of. */
  photos?: { session: PhotoSession; idOf: Map<File, number> };
  /** The conversation keeps its field's text in the drafts, whether it is open or not. */
  hasDraft: boolean;
  /** The outbox takes it over: the files are its own from then on. */
  toOutbox: boolean;
  /** False when it did not go. Missing while its photos and videos are still being made: others go before it. */
  go?: (files: File[], upload: UploadOptions | undefined, nonce: string) => Promise<boolean>;
  /** A sticker or a GIF, which is not in the field: what it is. */
  alone?: string;
  /** Set once it is on its way. */
  stopper?: AbortController;
};

/** What a field gets back. */
export type Returned = Pick<ComposerSend, "id" | "written" | "files" | "reply">;

type ComposerSendState = {
  sends: Record<string, ComposerSend[]>;
  /** Of the upload that runs. Apart from the list, so that a tick does not draw every file again. */
  progress: Record<string, UploadProgress>;
  nextId: number;
  add: (key: string, send: Omit<ComposerSend, "id" | "nonce" | "stopper">) => number;
  /** What it was waiting for is made. */
  ready: (key: string, id: number, made: Required<Pick<ComposerSend, "files" | "go">> & Pick<ComposerSend, "photos">) => void;
  /** It does not go after all. */
  cancel: (key: string, id: number) => void;
  /** One that waits goes without this file. Without any left it does not go at all, and its text comes back. */
  takeAway: (key: string, id: number, file: File) => void;
  /** Stops the upload that runs. */
  stop: (key: string) => void;
};

const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([one]) => one !== key));

const fields = new Map<string, (back: Returned) => void>();

/** Whoever shows the field of a conversation gets back what did not go. */
export function onReturned(key: string, take: (back: Returned) => void): () => void {
  fields.set(key, take);
  return () => { if (fields.get(key) === take) fields.delete(key); };
}

/**
 * What did not go may have arrived all the same, with only the answer lost. Sent again unchanged it keeps its number; changed
 * by anything it is another message.
 */
type Tried = { nonce: string; content: string; kind: "alone" | "text" | "files" };
const tried = new Map<string, Tried[]>();

/** Files and edits are remembered by number: they are large, and this must not keep them. */
const numbers = new WeakMap<object, number>();
let lastNumber = 0;
function numberOf(one: object): number {
  const number = numbers.get(one) ?? ++lastNumber;
  numbers.set(one, number);
  return number;
}

/** An untouched photo has no steps before it is opened, and an empty one after. */
const editOf = ({ history, size }: PhotoItem) => (history && !(size && isUntouched(history.now, size)) ? numberOf(history.now) : 0);

type Content = Pick<ComposerSend, "alone" | "written" | "reply" | "files" | "photos">;
/** `asFiles`: its photos are finished files from now on. */
function contentOf({ alone, written, reply, files, photos }: Content, asFiles = false): string {
  const own = asFiles ? files : files.filter((file) => !photos?.idOf.has(file));
  const items = asFiles ? [] : photos?.session.items ?? [];
  return JSON.stringify([
    alone, mentionsToTokens(written.text, written.mentions).trim(), reply?.id, own.map(numberOf), items.map((item) => [item.id, editOf(item)]),
  ]);
}

/** Its number from an earlier try, or a new one. */
function nonceFor(key: string, send: Content): string {
  const content = contentOf(send);
  const known = tried.get(key)?.find((one) => one.content === content);
  forget(key, (one) => one === known);
  return known?.nonce ?? randomId();
}

function forget(key: string, isGone: (one: Tried) => boolean) {
  const left = tried.get(key)?.filter((one) => !isGone(one)) ?? [];
  if (left.length) tried.set(key, left);
  else tried.delete(key);
}

/** The field was emptied, by hand or by a send: the same words later are a new message. Files and photos are never the same twice. */
export const forgetText = (key: string) => forget(key, ({ kind }) => kind === "text");

const listOf = (key: string) => useComposerSendStore.getState().sends[key] ?? [];

function replace(key: string, list: ComposerSend[]) {
  useComposerSendStore.setState(({ sends }) => ({ sends: list.length ? { ...sends, [key]: list } : without(sends, key) }));
}

const change = (key: string, id: number, by: Partial<ComposerSend>) =>
  replace(key, listOf(key).map((send) => (send.id === id ? { ...send, ...by } : send)));

/** Undefined when it is gone already: whoever removed it has dealt with what it held. */
function remove(key: string, id: number): ComposerSend | undefined {
  const send = listOf(key).find((one) => one.id === id);
  if (send) replace(key, listOf(key).filter((one) => one !== send));
  return send;
}

/** What came back since something was last sent from the field, by the order it was sent in. Its files by number, as above. */
const returned = new Map<string, { id: number; text: string; files: number[] }[]>();

function part({ text, mentions }: MentionText, from: number, to = text.length): MentionText {
  return {
    text: text.slice(from, to),
    mentions: mentions.filter((m) => m.start >= from && m.end <= to).map((m) => ({ ...m, start: m.start - from, end: m.end - from })),
  };
}

/** The field's text with what came back: behind what was sent earlier, as far as that still stands there, and before the rest. */
export function placeText(key: string, { id, written }: Pick<Returned, "id" | "written">, now: MentionText): MentionText {
  if (!written.text) return now;
  let at = 0;
  for (const { id: other, text } of returned.get(key) ?? []) {
    if (other >= id) break;
    if (!text) continue;
    const end = at + text.length;
    if (!now.text.startsWith(text, at) || (end < now.text.length && now.text[end] !== "\n")) break;
    at = end + 1;
  }
  if (!at) return joinWritten(written, now);
  return joinWritten(joinWritten(part(now, 0, at - 1), written), part(now, at));
}

/** The same for its files. */
export function placeFiles(key: string, { id, files }: Pick<Returned, "id" | "files">, now: File[]): File[] {
  const earlier = (returned.get(key) ?? []).filter((one) => one.id < id).flatMap((one) => one.files);
  const at = Math.max(-1, ...now.flatMap((file, i) => (earlier.includes(numberOf(file)) ? [i] : []))) + 1;
  return [...now.slice(0, at), ...files, ...now.slice(at)];
}

function giveBack(key: string, send: ComposerSend) {
  const { id, written, files, reply, photos, hasDraft } = send;
  const field = fields.get(key);
  // The editor lies over the field, and keeps every step. Without it they come back as the finished files.
  const isEditing = !field || key in usePhotoSessionStore.getState().sessions;
  if (send.stopper) {
    const one: Tried = { nonce: send.nonce, content: contentOf(send, !isEditing), kind: send.alone ? "alone" : files.length ? "files" : "text" };
    tried.set(key, [...tried.get(key) ?? [], one]);
  }
  if (photos?.session.items.length && isEditing) usePhotoSessionStore.getState().putBack(key, photos.session);
  else if (photos) discardSession(photos.session);
  const others = photos && isEditing ? files.filter((file) => !photos.idOf.has(file)) : files;
  returned.set(key, [...returned.get(key) ?? [], { id, text: written.text, files: others.map(numberOf) }].sort((a, b) => a.id - b.id));
  if (field) return field({ id, written, files: others, reply });
  others.forEach(releaseNativeFile);
  if (hasDraft) {
    useMobileStore.getState().updateDraft(key, (draft) => ({ ...draft, ...placeText(key, send, draft), reply: draft.reply ?? reply }));
  }
}

function settle(key: string, send: ComposerSend, isSent: boolean) {
  if (!isSent) return giveBack(key, send);
  // Picked again after something else went, a sticker is meant once more.
  forget(key, ({ kind }) => kind === "alone");
  if (!send.toOutbox) send.files.forEach(releaseNativeFile);
  if (send.photos) discardSession(send.photos.session);
}

/** The next one, unless one is on its way. It starts at once: the outbox's bubble has to show in the same moment. */
async function run(key: string) {
  const send = listOf(key).some((one) => one.stopper) ? undefined : listOf(key).find((one) => one.go);
  if (!send?.go) return;
  const { id, files, toOutbox, go, nonce } = send;
  const stopper = new AbortController();
  const tell = (now: UploadProgress) => {
    if (!stopper.signal.aborted) useComposerSendStore.setState(({ progress }) => ({ progress: { ...progress, [key]: now } }));
  };
  const isUpload = !toOutbox && files.length > 0;
  change(key, id, { stopper });
  if (isUpload) tell({ loaded: 0, total: null });
  let isSent = false;
  try {
    isSent = await go(files, isUpload ? { signal: stopper.signal, onProgress: (loaded, total) => tell({ loaded, total }) } : undefined, nonce);
  } catch (err) {
    console.error("[composerSends] a send failed:", err);
  }
  const done = remove(key, id);
  // The account signed out meanwhile: whatever is here now is not its business.
  if (!done) return;
  if (isUpload) useComposerSendStore.setState(({ progress }) => ({ progress: without(progress, key) }));
  settle(key, done, isSent);
  void run(key);
}

export const useComposerSendStore = create<ComposerSendState>((set, get) => ({
  sends: {},
  progress: {},
  nextId: 0,
  add: (key, send) => {
    const { nextId } = get();
    set({ nextId: nextId + 1 });
    // It took what the field held along.
    if (!send.alone) returned.delete(key);
    replace(key, [...listOf(key), { ...send, id: nextId, nonce: send.go ? nonceFor(key, send) : "" }]);
    void run(key);
    return nextId;
  },
  ready: (key, id, made) => {
    const send = listOf(key).find((one) => one.id === id);
    if (!send) return;
    change(key, id, { ...made, nonce: nonceFor(key, { ...send, ...made }) });
    void run(key);
  },
  cancel: (key, id) => {
    const send = remove(key, id);
    if (send) giveBack(key, send);
  },
  takeAway: (key, id, file) => {
    const send = listOf(key).find((one) => one.id === id);
    if (!send || send.stopper) return;
    releaseNativeFile(file);
    const files = send.files.filter((one) => one !== file);
    let { photos } = send;
    if (photos) {
      const { session, idOf } = photos;
      const isIt = (item: { id: number }) => item.id === idOf.get(file);
      discardVideos(session.items.filter(isIt).map((item) => item.media));
      photos = { idOf, session: { ...session, items: session.items.filter((item) => !isIt(item)) } };
    }
    // Another message than the one that may have arrived.
    if (files.length) return change(key, id, { files, photos, nonce: randomId() });
    remove(key, id);
    giveBack(key, { ...send, files, photos });
  },
  stop: (key) => listOf(key).find((send) => send.stopper)?.stopper?.abort(),
}));

/**
 * These conversations are over for the user, and their drafts with them: a voice chat that was left, a group they are no
 * longer in. No text comes back and nothing that waits goes out; photos stay with the conversation, as those in the editor do.
 */
export function endSends(isOver: (key: string) => boolean) {
  for (const kept of [tried, returned]) for (const key of [...kept.keys()].filter(isOver)) kept.delete(key);
  for (const key of Object.keys(useComposerSendStore.getState().sends).filter(isOver)) {
    const all = listOf(key).map((send) => ({ ...send, written: NOTHING_WRITTEN, reply: null }));
    replace(key, all.filter((send) => send.stopper));
    for (const send of all) {
      if (send.stopper) send.stopper.abort();
      else giveBack(key, send);
    }
  }
}

/** The account signs out: nothing goes on, and nothing comes back. */
export function resetComposerSends() {
  const all = Object.values(useComposerSendStore.getState().sends).flat();
  useComposerSendStore.setState({ sends: {}, progress: {} });
  tried.clear();
  returned.clear();
  for (const { stopper, files, photos } of all) {
    stopper?.abort();
    files.forEach(releaseNativeFile);
    if (photos) discardSession(photos.session);
  }
}
