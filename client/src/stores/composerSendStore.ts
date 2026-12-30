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
import { joinWritten, NOTHING_WRITTEN, type MentionText } from "../utils/mentions";
import { releaseNativeFile } from "../utils/nativePicker";
import { useMobileStore } from "./mobileStore";
import { discardSession, usePhotoSessionStore, type PhotoSession } from "./photoSessionStore";

export type ComposerSend = {
  id: number;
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
  go?: (files: File[], upload?: UploadOptions) => Promise<boolean>;
  /** Set once it is on its way. */
  stopper?: AbortController;
};

/** What a field gets back. */
export type Returned = Pick<ComposerSend, "written" | "files" | "reply">;

type ComposerSendState = {
  sends: Record<string, ComposerSend[]>;
  /** Of the upload that runs. Apart from the list, so that a tick does not draw every file again. */
  progress: Record<string, UploadProgress>;
  nextId: number;
  add: (key: string, send: Omit<ComposerSend, "id" | "stopper">) => number;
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

function giveBack(key: string, { written, files, reply, photos, hasDraft }: ComposerSend) {
  const field = fields.get(key);
  // The editor lies over the field, and keeps every step. Without it they come back as the finished files.
  const isEditing = !field || key in usePhotoSessionStore.getState().sessions;
  if (photos?.session.items.length && isEditing) usePhotoSessionStore.getState().putBack(key, photos.session);
  else if (photos) discardSession(photos.session);
  const others = photos && isEditing ? files.filter((file) => !photos.idOf.has(file)) : files;
  if (field) return field({ written, files: others, reply });
  others.forEach(releaseNativeFile);
  if (hasDraft) {
    useMobileStore.getState().updateDraft(key, (draft) => ({ ...draft, ...joinWritten(written, draft), reply: draft.reply ?? reply }));
  }
}

function settle(key: string, send: ComposerSend, isSent: boolean) {
  if (!isSent) return giveBack(key, send);
  if (!send.toOutbox) send.files.forEach(releaseNativeFile);
  if (send.photos) discardSession(send.photos.session);
}

/** The next one, unless one is on its way. It starts at once: the outbox's bubble has to show in the same moment. */
async function run(key: string) {
  const send = listOf(key).some((one) => one.stopper) ? undefined : listOf(key).find((one) => one.go);
  if (!send?.go) return;
  const { id, files, toOutbox, go } = send;
  const stopper = new AbortController();
  const tell = (now: UploadProgress) => {
    if (!stopper.signal.aborted) useComposerSendStore.setState(({ progress }) => ({ progress: { ...progress, [key]: now } }));
  };
  const isUpload = !toOutbox && files.length > 0;
  change(key, id, { stopper });
  if (isUpload) tell({ loaded: 0, total: null });
  let isSent = false;
  try {
    isSent = await go(files, isUpload ? { signal: stopper.signal, onProgress: (loaded, total) => tell({ loaded, total }) } : undefined);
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
    replace(key, [...listOf(key), { ...send, id: nextId }]);
    void run(key);
    return nextId;
  },
  ready: (key, id, made) => {
    change(key, id, made);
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
    if (files.length) return change(key, id, { files, photos });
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
  for (const { stopper, files, photos } of all) {
    stopper?.abort();
    files.forEach(releaseNativeFile);
    if (photos) discardSession(photos.session);
  }
}
