import { useCallback, useEffect, useState } from "react";
import { isPhoneVideo, type Media } from "../../native/videoEdit";
import { usePhotoSessionStore, type PhotoItem } from "../../stores/photoSessionStore";
import { begin, commit, redo, undo, untouched, type Edit, type History } from "../../utils/photoEdit";
import { paintFinished } from "../../utils/photoPaint";
import { openPicture, openVideo, THUMB_EDGE } from "./openMedia";

/** The page cannot work on a video that is no file of the phone. */
const canOpen = (item: PhotoItem) => !item.isClosed && (!item.isVideo || isPhoneVideo(item.media));

/** The pictures and videos of a conversation's session, each with its own steps to undo. The files stay as they came. */
export function usePhotoItems(key: string) {
  const session = usePhotoSessionStore((s) => s.sessions[key]);
  const items = session?.items ?? [];
  /** The current picture at the size of a screen. */
  const [screen, setScreen] = useState<{ id: number; source: HTMLCanvasElement } | null>(null);
  const current = items.find((item) => item.id === session?.currentId) ?? items[0];

  const change = useCallback((id: number, by: (item: PhotoItem) => PhotoItem) => {
    usePhotoSessionStore.getState().change(key, ({ items: now }) => ({ items: now.map((item) => (item.id === id ? by(item) : item)) }));
  }, [key]);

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

  return {
    items, current, source, part: session?.part ?? null,
    select: (id: number) => usePhotoSessionStore.getState().change(key, () => ({ currentId: id })),
    add: (media: Media[]) => usePhotoSessionStore.getState().add(key, media),
    remove: (id: number) => usePhotoSessionStore.getState().remove(key, id),
    /** Works on what the photo is by then, whichever photo is shown. */
    edit: (id: number, by: (edit: Edit) => Edit) => step(id, (history) => commit(history, by(history.now))),
    undo: (id: number) => step(id, undo),
    redo: (id: number) => step(id, redo),
  };
}
