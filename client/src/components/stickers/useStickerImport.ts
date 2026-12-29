import { useCallback, useEffect, useRef, useState } from "react";
import { getStorageUsage } from "../../api/profile";
import {
  canFindStickers, chooseFolder, findStickers, forgetFolder, isFolderAllowed, pictureSrc, readFound, stopFinding,
} from "../../native/stickerFinder";
import { useStickerStore } from "../../stores/stickerStore";
import type { StickerLibrary } from "../../types";
import { mapWithConcurrency } from "../../utils/concurrency";
import { randomId } from "../../utils/randomId";
import { isLargeEnough } from "../../utils/stickerCut";
import { encodeSticker, readPicture } from "../../utils/stickerImage";

/** A picture that can be marked for adding: found on the phone, or chosen by the user. */
export type ImportItem = { id: string; size: number; src: string; read: () => Promise<Blob> };
/** What a look at the bytes said: kept already, or (as a chat text key) why it cannot be a sticker. */
export type ItemState = "kept" | { refused: string };
/** The phone's folder: not allowed yet, being searched, done, or why not. */
export type FolderState = "none" | "searching" | "found" | "failed";
export type ImportResult = { added: number; kept: number; reasons: Record<string, number> };

const CONCURRENCY = 6;
/** The server takes so many a minute; the rest waits instead of failing. */
export const TOO_FAST_WAIT_MS = 15_000;
/** Refusals that meet every picture after this one too. */
const FINAL = new Set(["stickerLimit", "stickerQuota"]);
/** So many failures in a row are a lost connection, not bad pictures. */
const LOST_AFTER = 3;

async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const hashesOf = (library: StickerLibrary | null) => new Set(library?.stickers.map((s) => s.sha256));

export function useStickerImport(library: StickerLibrary) {
  const upload = useStickerStore((s) => s.upload);
  const [folder, setFolder] = useState<FolderState>("none");
  const [items, setItems] = useState<ImportItem[]>([]);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [states, setStates] = useState<Record<string, ItemState>>({});
  const [progress, setProgress] = useState<{ done: number; total: number; isWaiting: boolean } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  /** What the account can still store; unknown until told. */
  const [storageLeft, setStorageLeft] = useState(Infinity);
  const looked = useRef(new Set<string>());
  const run = useRef<{ isStopped: boolean } | null>(null);
  const urls = useRef<string[]>([]);
  const isOpen = useRef(true);

  const readStorage = useCallback(async () => {
    const res = await getStorageUsage();
    if (isOpen.current && res.success && res.data) setStorageLeft(Math.max(0, res.data.quota_bytes - res.data.bytes_used));
  }, []);

  const search = useCallback(async () => {
    setFolder("searching");
    const found = await findStickers();
    if (!isOpen.current || found === "stopped") return;
    if (typeof found === "string") return setFolder(found === "denied" ? "none" : "failed");
    const seen = found.map(({ uri, size }): ImportItem => ({ id: uri, size, src: pictureSrc(uri), read: () => readFound(uri) }));
    const ids = new Set(seen.map((item) => item.id));
    // The user's own files stay; a second search replaces what the first one found.
    setItems((held) => [...held.filter((item) => item.src.startsWith("blob:")), ...seen]);
    setMarked((held) => new Set([...held].filter((id) => ids.has(id) || id.startsWith("file-"))));
    setFolder("found");
  }, []);

  useEffect(() => {
    isOpen.current = true;
    const made = urls.current;
    void readStorage();
    if (canFindStickers()) void isFolderAllowed().then((allowed) => { if (allowed && isOpen.current) void search(); });
    return () => {
      isOpen.current = false;
      if (run.current) run.current.isStopped = true;
      if (canFindStickers()) void stopFinding();
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [readStorage, search]);

  async function choose() {
    const failure = await chooseFolder();
    if (!failure) await search();
    else if (failure !== "cancelled") setFolder("failed");
  }

  async function forget() {
    await forgetFolder();
    setItems((held) => held.filter((item) => item.src.startsWith("blob:")));
    setMarked((held) => new Set([...held].filter((id) => id.startsWith("file-"))));
    setFolder("none");
  }

  function addFiles(files: File[]) {
    const own = files.map((file): ImportItem => {
      const src = URL.createObjectURL(file);
      urls.current.push(src);
      return { id: `file-${randomId()}`, size: file.size, src, read: async () => file };
    });
    setItems((held) => [...own, ...held]);
    // Chosen one by one already.
    setMarked((held) => new Set([...held, ...own.map((item) => item.id)]));
  }

  const unmark = (id: string) => setMarked((held) => {
    if (!held.has(id)) return held;
    const next = new Set(held);
    next.delete(id);
    return next;
  });

  function toggle(id: string) {
    if (marked.has(id)) unmark(id);
    else setMarked(new Set(marked).add(id));
  }

  /** Called for what scrolls into view: reading a thousand files up front would take the phone a minute. */
  const look = useCallback(async (item: ImportItem) => {
    if (looked.current.has(item.id)) return;
    looked.current.add(item.id);
    let state: ItemState | undefined;
    try {
      const blob = await item.read();
      const picture = await readPicture(blob, library.limits);
      if ("refused" in picture) state = { refused: picture.refused };
      else if (hashesOf(library).has(await sha256(blob))) state = "kept";
    } catch {
      state = { refused: "stickerUnreadable" };
    }
    if (!isOpen.current || !state) return;
    const known = state;
    setStates((held) => ({ ...held, [item.id]: known }));
    unmark(item.id);
  }, [library]);

  /** The reason it was not added, "kept" when it is saved already, null when it is in. */
  async function addOne(item: ImportItem, packId: string | null, mine: { isStopped: boolean }): Promise<string | null> {
    let blob: Blob;
    try {
      blob = await item.read();
    } catch {
      return "stickerUnreadable";
    }
    const picture = await readPicture(blob, library.limits).catch(() => ({ refused: "stickerInvalidImage" }));
    if ("refused" in picture) return picture.refused;
    if ("still" in picture && !isLargeEnough({ shape: "whole" }, picture, library.limits)) return "stickerDimensions";
    const sticker = "still" in picture ? await encodeSticker(picture, library.limits).catch(() => null) : picture.moving;
    if (!sticker) return "stickerTooLarge";
    // As in the grid: one marked with the rest may not have been looked at yet.
    if (hashesOf(useStickerStore.getState().library).has(await sha256(sticker))) return "kept";
    for (;;) {
      const reason = await upload(sticker, packId);
      if (reason !== "stickerTooFast" || mine.isStopped) return reason;
      setProgress((held) => held && { ...held, isWaiting: true });
      await wait(TOO_FAST_WAIT_MS);
      if (mine.isStopped) return reason;
      setProgress((held) => held && { ...held, isWaiting: false });
    }
  }

  /** What could not be added stays marked, so a second press goes on from there. */
  async function add(packId: string | null) {
    const chosen = items.filter((item) => marked.has(item.id));
    // What is saved last comes first there, so the newest goes last. A pack keeps the order of the grid.
    if (!packId) chosen.reverse();
    if (run.current || chosen.length === 0) return;
    const mine = { isStopped: false };
    run.current = mine;
    const counts: ImportResult = { added: 0, kept: 0, reasons: {} };
    let failuresInARow = 0;
    setResult(null);
    setProgress({ done: 0, total: chosen.length, isWaiting: false });
    await mapWithConcurrency(chosen, CONCURRENCY, async (item) => {
      if (mine.isStopped) return;
      const reason = await addOne(item, packId, mine);
      if (!isOpen.current) return;
      if (!reason || reason === "kept") {
        failuresInARow = 0;
        if (reason) counts.kept++;
        else counts.added++;
        unmark(item.id);
        setStates((held) => ({ ...held, [item.id]: "kept" }));
      } else {
        // A stop in the middle of a wait is the user's, not a refusal.
        if (mine.isStopped && reason === "stickerTooFast") return;
        counts.reasons[reason] = (counts.reasons[reason] ?? 0) + 1;
        failuresInARow = reason === "stickerFailed" ? failuresInARow + 1 : 0;
        if (FINAL.has(reason) || failuresInARow >= LOST_AFTER) mine.isStopped = true;
      }
      setProgress((held) => held && { ...held, done: held.done + 1 });
    });
    run.current = null;
    if (!isOpen.current) return;
    setProgress(null);
    setResult(counts);
    void readStorage();
  }

  const stop = () => { if (run.current) run.current.isStopped = true; };

  /** Bytes the marked ones take; a still one that is too large is scaled down to the limit first. */
  const markedBytes = items.reduce((sum, item) => sum + (marked.has(item.id) ? Math.min(item.size, library.limits.max_animated_bytes) : 0), 0);

  return {
    folder, items, marked, states, progress, result, look, toggle, addFiles, choose, forget, search, add, stop,
    clear: () => setMarked(new Set()),
    /** The newest that fit; what turns out to be kept or unusable is left out while adding. */
    markAll: (room: number) => setMarked(new Set(items.filter((item) => !states[item.id]).slice(0, room).map((item) => item.id))), hasStorage: markedBytes <= storageLeft,
  };
}
