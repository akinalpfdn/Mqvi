/**
 * What is in the photo editor, by conversation. The editor closes with the message field it belongs to, as when a
 * notification opens another conversation; the pictures and what was done to them wait here until they are sent or left.
 */

import { create } from "zustand";
import { discardFile } from "../native/shotCamera";
import { discardVideo, discardVideos, isPhoneVideo, type Media, type VideoFacts } from "../native/videoEdit";
import type { History, Size } from "../utils/photoEdit";
import type { StampPicture } from "../utils/photoStamps";

export type PhotoItem = {
  /** For good, and nobody else's: work that takes long finds its picture by it. */
  id: number;
  media: Media;
  isVideo: boolean;
  /** Of a video that the phone can work on. */
  facts?: VideoFacts;
  /** Upright. Null until it was opened once. */
  size: Size | null;
  history: History | null;
  thumb: string;
  /** Neither the page nor the phone can open it: it goes out as it is. */
  isClosed?: boolean;
};

/** Moving stickers as files of the phone, each made once however often it is on the videos. */
export type StickerFrames = Map<Blob, Promise<string>>;

export type PhotoSession = {
  items: PhotoItem[];
  currentId: number;
  /** From 0 to 1 while the files are made. */
  part: number | null;
  /** Stops that. */
  stopper: AbortController | null;
  /** Of this session alone, and always the same map: a video that is being made puts its own in. */
  frames: StickerFrames;
  /** Each sticker is fetched once, so that its places share one file. */
  stickers: Map<string, Promise<StampPicture>>;
};

type PhotoSessionState = {
  sessions: Record<string, PhotoSession>;
  nextId: number;
  /** Beside what is there already. */
  add: (key: string, media: Media[]) => void;
  change: (key: string, by: (session: PhotoSession) => Partial<PhotoSession>) => void;
  remove: (key: string, id: number) => void;
  /** Left. */
  close: (key: string) => void;
  /** For a send: whoever takes these puts them back or discards them. The others stay. Without `ids`, all. */
  take: (key: string, ids?: number[]) => PhotoSession | undefined;
  putBack: (key: string, session: PhotoSession) => void;
};

export const newItem = (media: Media, id: number): PhotoItem => ({
  id, media, isVideo: isPhoneVideo(media) || media.type.startsWith("video/"), size: null, history: null, thumb: "",
});

export function discardFrames(frames: StickerFrames) {
  for (const made of frames.values()) void made.then(discardFile, () => {});
  frames.clear();
}

/** Its files are needed no more. */
export function discardSession({ items, frames, stopper }: PhotoSession) {
  stopper?.abort();
  discardVideos(items.map((item) => item.media));
  discardFrames(frames);
}

export const usePhotoSessionStore = create<PhotoSessionState>((set, get) => ({
  sessions: {},
  nextId: 0,
  add: (key, media) => {
    if (!media.length) return;
    const { nextId } = get();
    const before = get().sessions[key] ?? { items: [], currentId: 0, part: null, stopper: null, frames: new Map(), stickers: new Map() };
    const made = media.map((one, i) => newItem(one, nextId + i));
    const session = { ...before, items: [...before.items, ...made], currentId: made[0].id };
    set(({ sessions }) => ({ sessions: { ...sessions, [key]: session }, nextId: nextId + made.length }));
  },
  change: (key, by) => set(({ sessions }) => {
    const session = sessions[key];
    return session ? { sessions: { ...sessions, [key]: { ...session, ...by(session) } } } : {};
  }),
  remove: (key, id) => {
    const session = get().sessions[key];
    const at = session?.items.findIndex((item) => item.id === id) ?? -1;
    if (at < 0) return;
    const { media } = session.items[at];
    if (isPhoneVideo(media)) discardVideo(media);
    const items = session.items.filter((item) => item.id !== id);
    get().change(key, () => ({ items, currentId: id === session.currentId ? (items[at] ?? items.at(-1))?.id ?? -1 : session.currentId }));
  },
  close: (key) => {
    const session = get().take(key);
    if (session) discardSession(session);
  },
  take: (key, ids) => {
    const session = get().sessions[key];
    if (!session) return undefined;
    const isTaken = (item: PhotoItem) => !ids || ids.includes(item.id);
    const items = session.items.filter(isTaken), left = session.items.filter((item) => !isTaken(item));
    if (ids && !items.length) return undefined;
    const sessions = Object.fromEntries(Object.entries(get().sessions).filter(([one]) => one !== key));
    const currentOf = (some: PhotoItem[]) => (some.some((item) => item.id === session.currentId) ? session.currentId : some[0]?.id ?? -1);
    if (left.length) {
      // The frames go with what is taken; whoever needs them again makes them again.
      sessions[key] = { ...session, items: left, currentId: currentOf(left), part: null, stopper: null, frames: new Map() };
    }
    set({ sessions });
    return { ...session, items, currentId: currentOf(items) };
  },
  putBack: (key, session) => {
    const newer = get().sessions[key];
    if (!newer) return set(({ sessions }) => ({ sessions: { ...sessions, [key]: { ...session, part: null, stopper: null } } }));
    // Something was begun here meanwhile, and may be on its way: it goes on as it is, beside these.
    const twice: StickerFrames = new Map();
    for (const [sticker, made] of session.frames) (newer.frames.has(sticker) ? twice : newer.frames).set(sticker, made);
    discardFrames(twice);
    for (const [id, picture] of session.stickers) if (!newer.stickers.has(id)) newer.stickers.set(id, picture);
    // Numbers are given in the order they came.
    get().change(key, ({ items }) => ({ items: [...session.items, ...items].sort((a, b) => a.id - b.id) }));
  },
}));

/** The account signs out. */
export function resetPhotoSessions() {
  const { sessions, close } = usePhotoSessionStore.getState();
  Object.keys(sessions).forEach(close);
}
