import { useCallback, useEffect, useRef, useState } from "react";
import { fitWithin } from "../../utils/imageEncoding";
import { begin, commit, redo, undo, untouched, type Edit, type History, type Size } from "../../utils/photoEdit";
import { finishPhoto, openPhoto } from "../../utils/photoFile";
import { paintFinished } from "../../utils/photoPaint";

/** Sharp on any phone's screen, and quick to draw while a finger moves. */
const SCREEN_EDGE = 2048;
const THUMB_EDGE = 160;

export type PhotoItem = {
  id: number;
  file: File;
  isVideo: boolean;
  /** Upright. Null until it was opened once. */
  size: Size | null;
  history: History | null;
  thumb: string;
  /** Neither the page nor the phone can open it: it goes out as it is. */
  isClosed?: boolean;
};

function shrink(source: ImageBitmap, edge: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, fitWithin(source.width, source.height, edge, edge));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const newItem = (file: File, id: number): PhotoItem => ({
  id, file, isVideo: file.type.startsWith("video/"), size: null, history: null, thumb: "",
});

async function sizeOf(file: File): Promise<Size> {
  const bitmap = await openPhoto(file);
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** The pictures in the editor, each with its own steps to undo. The files stay as they came. */
export function usePhotoItems(first: File[]) {
  const [items, setItems] = useState(() => first.map(newItem));
  const nextId = useRef(first.length);
  const [currentId, setCurrentId] = useState(0);
  /** The current picture at the size of a screen. */
  const [screen, setScreen] = useState<{ id: number; source: HTMLCanvasElement } | null>(null);
  const current = items.find((item) => item.id === currentId) ?? items[0];

  const change = useCallback((id: number, by: (item: PhotoItem) => PhotoItem) => {
    setItems((now) => now.map((item) => (item.id === id ? by(item) : item)));
  }, []);

  // One after another: a phone's photos opened together would not fit its memory.
  const unopened = items.find((item) => !item.isVideo && !item.size && !item.isClosed);
  const openId = current && !current.isVideo && !current.isClosed && screen?.id !== current.id ? current.id : unopened?.id;
  const openFile = items.find((item) => item.id === openId)?.file;
  const isCurrent = openId !== undefined && openId === current?.id;
  useEffect(() => {
    if (openId === undefined || !openFile) return;
    let disposed = false;
    void openPhoto(openFile).then((bitmap) => {
      const size = { width: bitmap.width, height: bitmap.height };
      const thumb = shrink(bitmap, THUMB_EDGE).toDataURL("image/jpeg", 0.8);
      const source = isCurrent && !disposed ? shrink(bitmap, SCREEN_EDGE) : null;
      bitmap.close();
      if (disposed) return;
      if (source) setScreen({ id: openId, source });
      change(openId, (item) => ({ ...item, size, thumb: item.thumb || thumb, history: item.history ?? begin(untouched(size)) }));
    }).catch((err) => {
      if (disposed) return;
      console.error("[photoEditor] a picture could not be opened:", err);
      change(openId, (item) => ({ ...item, isClosed: true }));
    });
    return () => { disposed = true; };
  }, [openId, openFile, isCurrent, change]);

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

  function add(files: File[]) {
    if (!files.length) return;
    const made = files.map((file) => newItem(file, nextId.current++));
    setItems((now) => [...now, ...made]);
    setCurrentId(made[0].id);
  }

  function remove(id: number) {
    const at = items.findIndex((item) => item.id === id);
    const left = items.filter((item) => item.id !== id);
    setItems(left);
    if (id === current?.id) setCurrentId((left[at] ?? left.at(-1))?.id ?? -1);
  }

  /** The files to send, in their order. Null when one of them cannot be made. */
  async function finish(maxBytes: number): Promise<File[] | null> {
    const finished: File[] = [];
    for (const item of items) {
      if (item.isVideo || item.isClosed) {
        finished.push(item.file);
        continue;
      }
      try {
        const size = item.size ?? await sizeOf(item.file);
        const file = await finishPhoto(item.file, size, item.history?.now ?? untouched(size), maxBytes);
        if (!file) return null;
        finished.push(file);
      } catch (err) {
        console.error("[photoEditor] a picture could not be finished:", err);
        return null;
      }
    }
    return finished;
  }

  return {
    items, current, source, select: setCurrentId, add, remove, finish,
    /** Works on what the photo is by then, whichever photo is shown. */
    edit: (id: number, by: (edit: Edit) => Edit) => step(id, (history) => commit(history, by(history.now))),
    undo: (id: number) => step(id, undo),
    redo: (id: number) => step(id, redo),
  };
}
