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
  nextId: number;
  /** From 0 to 1 while the files are made. */
  part: number | null;
  isStopped: boolean;
  frames: StickerFrames;
  /** Each sticker is fetched once, so that its places share one file. */
  stickers: Map<string, Promise<StampPicture>>;
};

type PhotoSessionState = {
  sessions: Record<string, PhotoSession>;
  /** Beside what is there already. */
  add: (key: string, media: Media[]) => void;
  change: (key: string, by: (session: PhotoSession) => Partial<PhotoSession>) => void;
  remove: (key: string, id: number) => void;
  /** Sent, or left. */
  close: (key: string) => void;
};

export const newItem = (media: Media, id: number): PhotoItem => ({
  id, media, isVideo: isPhoneVideo(media) || media.type.startsWith("video/"), size: null, history: null, thumb: "",
});

export function discardFrames(frames: StickerFrames) {
  for (const made of frames.values()) void made.then(discardFile, () => {});
  frames.clear();
}

function discard({ items, frames }: PhotoSession) {
  discardVideos(items.map((item) => item.media));
  discardFrames(frames);
}

export const usePhotoSessionStore = create<PhotoSessionState>((set, get) => ({
  sessions: {},
  add: (key, media) => {
    if (!media.length) return;
    const before = get().sessions[key] ?? { items: [], currentId: 0, nextId: 0, part: null, isStopped: false, frames: new Map(), stickers: new Map() };
    const made = media.map((one, i) => newItem(one, before.nextId + i));
    const session = { ...before, items: [...before.items, ...made], currentId: made[0].id, nextId: before.nextId + made.length };
    set(({ sessions }) => ({ sessions: { ...sessions, [key]: session } }));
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
    const session = get().sessions[key];
    if (!session) return;
    set(({ sessions }) => ({ sessions: Object.fromEntries(Object.entries(sessions).filter(([one]) => one !== key)) }));
    discard(session);
  },
}));

/** The account signs out. */
export function resetPhotoSessions() {
  const { sessions, close } = usePhotoSessionStore.getState();
  Object.keys(sessions).forEach(close);
}
