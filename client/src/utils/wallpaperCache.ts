// One original custom image, one processed copy and one processed image per built-in scheme.
import type { ThemeScheme } from "../styles/themes";
import { blurWallpaper, builtInWallpaper } from "./wallpaperBlur";

const DB_NAME = "mqvi_wallpaper";
const STORE = "wallpaper";
type Entry = { url: string; blob: Blob };

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function read(key: string, url: string): Promise<Blob | null> {
  try {
    const db = await openDB();
    try {
      return await new Promise<Blob | null>((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).get(key);
        req.onsuccess = () => {
          const cached: Entry | undefined = req.result;
          resolve(cached?.url === url ? cached.blob : null);
        };
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function change(update: (store: IDBObjectStore) => void): Promise<void> {
  try {
    const db = await openDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        update(tx.objectStore(STORE));
      });
    } finally {
      db.close();
    }
  } catch {
    // Storage is optional. The decoded image still works for this session.
  }
}

export async function clearWallpaperCache() {
  await change((store) => {
    store.delete("current");
    store.delete("custom");
  });
}

export async function cacheUploadedWallpaper(url: string, blob: Blob, blur: number, filtered: Blob | null) {
  await change((store) => {
    store.put({ url, blob }, "current");
    if (filtered) store.put({ url: cacheKey(url, blur), blob: filtered }, "custom");
    else store.delete("custom");
  });
}

async function original(url: string): Promise<Blob> {
  const cached = await read("current", url);
  if (cached) return cached;
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error("Wallpaper unavailable");
  const blob = await res.blob();
  await change((store) => store.put({ url, blob }, "current"));
  return blob;
}

function cacheKey(source: string, blur: number) {
  return JSON.stringify([source, blur]);
}

export async function resolveWallpaper(url: string | null, scheme: ThemeScheme, blur: number): Promise<Blob | null> {
  if (!blur) return url ? original(url) : null;
  const slot = url ? "custom" : scheme;
  const key = cacheKey(url ?? "aksam-v1", blur);
  const cached = await read(slot, key);
  if (cached) return cached;
  const source = url ? await original(url) : builtInWallpaper(scheme);
  const blob = await blurWallpaper(source, blur);
  await change((store) => store.put({ url: key, blob }, slot));
  return blob;
}
