import { useCallback, useEffect, useRef, useState } from "react";
import { discardVideo, discardVideos, isPhoneVideo, VideoEdit, type Media, type PhoneVideo, type VideoFacts } from "../../native/videoEdit";
import { fitWithin } from "../../utils/imageEncoding";
import { begin, commit, redo, undo, untouched, type Edit, type History, type Size } from "../../utils/photoEdit";
import { openPhoto } from "../../utils/photoFile";
import { paintFinished } from "../../utils/photoPaint";

/** Sharp on any phone's screen, and quick to draw while a finger moves. */
const SCREEN_EDGE = 2048;
const THUMB_EDGE = 160;
/** What a video shows of itself: small frames along its length, and one to work on. */
const VIDEO_FRAMES = { frames: 10, frameEdge: 120, posterEdge: 1280 };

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

function shrink(source: ImageBitmap | HTMLImageElement, edge: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitWithin(source.width, source.height, edge, edge));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const newItem = (media: Media, id: number): PhotoItem => ({
  id, media, isVideo: isPhoneVideo(media) || media.type.startsWith("video/"), size: null, history: null, thumb: "",
});

/** The page cannot work on a video that is no file of the phone. */
const canOpen = (item: PhotoItem) => !item.isClosed && (!item.isVideo || isPhoneVideo(item.media));

type Opened = { size: Size; thumb: string; source: HTMLCanvasElement | null; facts?: VideoFacts };

async function openVideo(video: PhoneVideo, known: VideoFacts | undefined, forScreen: boolean): Promise<Opened> {
  const facts = known ?? await VideoEdit.probe({ path: video.path, ...VIDEO_FRAMES });
  const first = facts.poster ?? facts.frames[0];
  if (!first || !facts.width || !facts.height) throw new Error("a video without a picture");
  const poster = new Image();
  poster.src = `data:image/jpeg;base64,${first}`;
  await poster.decode();
  return {
    size: { width: facts.width, height: facts.height }, facts,
    thumb: shrink(poster, THUMB_EDGE).toDataURL("image/jpeg", 0.8), source: forScreen ? shrink(poster, SCREEN_EDGE) : null,
  };
}

async function openPicture(file: File, forScreen: boolean): Promise<Opened> {
  const bitmap = await openPhoto(file);
  const opened = {
    size: { width: bitmap.width, height: bitmap.height },
    thumb: shrink(bitmap, THUMB_EDGE).toDataURL("image/jpeg", 0.8), source: forScreen ? shrink(bitmap, SCREEN_EDGE) : null,
  };
  bitmap.close();
  return opened;
}

/** The pictures and videos in the editor, each with its own steps to undo. The files stay as they came. */
export function usePhotoItems(first: Media[]) {
  const [items, setItems] = useState(() => first.map(newItem));
  const nextId = useRef(first.length);
  const [currentId, setCurrentId] = useState(0);
  /** The current picture at the size of a screen. */
  const [screen, setScreen] = useState<{ id: number; source: HTMLCanvasElement } | null>(null);
  const current = items.find((item) => item.id === currentId) ?? items[0];

  const change = useCallback((id: number, by: (item: PhotoItem) => PhotoItem) => {
    setItems((now) => now.map((item) => (item.id === id ? by(item) : item)));
  }, []);

  // Whoever has the editor closed needs the videos no more: what was made of them is a file of its own.
  const held = useRef(first);
  useEffect(() => { held.current = items.map((item) => item.media); }, [items]);
  const isBusy = useRef(false), isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
      if (!isBusy.current) discardVideos(held.current);
    };
  }, []);

  /** Work on the files that is finished even when the editor goes meanwhile. */
  const keepFor = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    isBusy.current = true;
    try {
      return await work();
    } finally {
      isBusy.current = false;
      if (isGone.current) discardVideos(held.current);
    }
  }, []);

  // One after another: a phone's photos opened together would not fit its memory.
  const unopened = items.find((item) => canOpen(item) && !item.size);
  const openId = current && canOpen(current) && screen?.id !== current.id ? current.id : unopened?.id;
  const opening = items.find((item) => item.id === openId);
  const openMedia = opening?.media, openFacts = opening?.facts;
  const isCurrent = openId !== undefined && openId === current?.id;
  useEffect(() => {
    if (openId === undefined || !openMedia) return;
    let disposed = false;
    void (isPhoneVideo(openMedia) ? openVideo(openMedia, openFacts, isCurrent) : openPicture(openMedia, isCurrent)).then(({ size, thumb, source, facts }) => {
      if (disposed) return;
      if (source) setScreen({ id: openId, source });
      change(openId, (item) => ({ ...item, size, facts, thumb: item.thumb || thumb, history: item.history ?? begin(untouched(size)) }));
    }).catch((err) => {
      if (disposed) return;
      console.error("[photoEditor] a picture could not be opened:", err);
      change(openId, (item) => ({ ...item, isClosed: true }));
    });
    return () => { disposed = true; };
  }, [openId, openMedia, openFacts, isCurrent, change]);

  const source = screen && screen.id === current?.id ? screen.source : null;

  const now = current?.history?.now;
  const shownId = current?.id, size = current?.size;
  useEffect(() => {
    if (!source || !size || !now || shownId === undefined) return;
    // After the photo itself is drawn: nobody waits for the small one.
    const timer = setTimeout(() => {
      const { crop } = now.look;
      const thumb = paintFinished(source, size, now, THUMB_EDGE / Math.max(crop.width, crop.height)).toDataURL("image/jpeg", 0.8);
      change(shownId, (item) => ({ ...item, thumb }));
    });
    return () => clearTimeout(timer);
  }, [source, size, now, shownId, change]);

  const step = (id: number, by: (history: History) => History) =>
    change(id, (item) => (item.history ? { ...item, history: by(item.history) } : item));

  function add(media: Media[]) {
    if (!media.length) return;
    const made = media.map((one) => newItem(one, nextId.current++));
    setItems((now) => [...now, ...made]);
    setCurrentId(made[0].id);
  }

  function remove(id: number) {
    const at = items.findIndex((item) => item.id === id);
    const gone = items[at]?.media;
    if (gone && isPhoneVideo(gone)) discardVideo(gone);
    const left = items.filter((item) => item.id !== id);
    setItems(left);
    if (id === current?.id) setCurrentId((left[at] ?? left.at(-1))?.id ?? -1);
  }

  return {
    items, current, source, select: setCurrentId, add, remove, keepFor,
    /** Works on what the photo is by then, whichever photo is shown. */
    edit: (id: number, by: (edit: Edit) => Edit) => step(id, (history) => commit(history, by(history.now))),
    undo: (id: number) => step(id, undo),
    redo: (id: number) => step(id, redo),
  };
}
