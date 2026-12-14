// One original custom image, one processed copy and one processed image per built-in scheme.
import type { ThemeScheme } from "../styles/themes";
import { resolveAssetUrl } from "./constants";
import { blurWallpaper, builtInWallpaper } from "./wallpaperBlur";

const DB_NAME = "mqvi_wallpaper";
const STORE = "wallpaper";
type WallpaperSource = { url: string; key: string };
let customRevision = 0;

// Uploads get a unique path. Only the short-lived authorization changes on profile refresh.
export function wallpaperSource(userId: string, path: string): WallpaperSource {
  const url = resolveAssetUrl(path);
  const stable = new URL(url, globalThis.location?.href);
  if (stable.pathname.startsWith("/api/files/wallpapers/")) {
    stable.searchParams.delete("exp");
    stable.searchParams.delete("sig");
  }
  return { url, key: JSON.stringify([userId, stable.href]) };
}

type Entry = { key: string; blob: Blob };

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function read(slot: string, key: string): Promise<Blob | null> {
  try {
    const db = await openDB();
    try {
      return await new Promise<Blob | null>((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).get(slot);
        req.onsuccess = () => {
          const cached: Entry | undefined = req.result;
          resolve(cached?.key === key ? cached.blob : null);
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

async function change(update: (store: IDBObjectStore) => void, revision?: number): Promise<void> {
  try {
    const db = await openDB();
    try {
      if (revision !== undefined && revision !== customRevision) return;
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

// A late download or render must not repopulate a cleared slot or replace a newer upload.
export async function clearWallpaperCache() {
  await change((store) => {
    store.delete("current");
    store.delete("custom");
  }, ++customRevision);
}

export async function cacheUploadedWallpaper({ key }: WallpaperSource, blob: Blob, blur: number, filtered: Blob | null) {
  await change((store) => {
    store.put({ key, blob }, "current");
    if (filtered) store.put({ key: cacheKey(key, blur), blob: filtered }, "custom");
    else store.delete("custom");
  }, ++customRevision);
}

export async function resolveOriginal({ url, key }: WallpaperSource, revision = customRevision): Promise<Blob> {
  const cached = await read("current", key);
  if (cached) return cached;
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error("Wallpaper unavailable");
  const blob = await res.blob();
  await change((store) => store.put({ key, blob }, "current"), revision);
  return blob;
}

function cacheKey(source: string, blur: number) {
  return JSON.stringify([source, blur]);
}

export async function resolveWallpaper(photo: WallpaperSource | null, scheme: ThemeScheme, blur: number): Promise<Blob | null> {
  const revision = customRevision;
  if (!blur) return photo ? resolveOriginal(photo, revision) : null;
  const slot = photo ? "custom" : scheme;
  const key = cacheKey(photo?.key ?? "aksam-v1", blur);
  const cached = await read(slot, key);
  if (cached) return cached;
  const source = photo ? await resolveOriginal(photo, revision) : builtInWallpaper(scheme);
  const blob = await blurWallpaper(source, blur);
  await change((store) => store.put({ key, blob }, slot), photo ? revision : undefined);
  return blob;
}
