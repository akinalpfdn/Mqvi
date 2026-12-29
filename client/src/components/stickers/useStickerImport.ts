import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getStorageUsage } from "../../api/profile";
import {
  chooseFolder, findStickers, fingerprintsOf, forgetFolder, isFolderAllowed, pictureSrc, readFound, stopFinding,
} from "../../native/stickerFinder";
import { useStickerStore } from "../../stores/stickerStore";
import type { StickerLibrary } from "../../types";
import { mapWithConcurrency } from "../../utils/concurrency";
import { randomId } from "../../utils/randomId";
import { isLargeEnough } from "../../utils/stickerCut";
import { encodeSticker, readPicture } from "../../utils/stickerImage";
import { readStickerSources, rememberStickerSource } from "../../utils/stickerSources";

/** A picture that can be marked for adding: found on the phone, or chosen by the user. */
export type ImportItem = { id: string; size: number; src: string; read: () => Promise<Blob> };
/** Saved already, or (as a chat text key) why it cannot be a sticker. */
export type ItemState = "kept" | { refused: string };
/** The phone's folder: not allowed yet, being searched, done, or why not. */
export type FolderState = "none" | "searching" | "found" | "failed";
export type ImportResult = { added: number; kept: number; reasons: Record<string, number> };

const CONCURRENCY = 6;
/** How many files the phone is asked about at a time: the first ones show while it reads the rest. */
const CHECK_AT_ONCE = 48;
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

const ownItem = (file: File): ImportItem => ({ id: `file-${randomId()}`, size: file.size, src: URL.createObjectURL(file), read: async () => file });

/** With `given`, for files the user chose; without, for what lies on the phone. */
export function useStickerImport(library: StickerLibrary, given: File[] | undefined) {
  const upload = useStickerStore((s) => s.upload);
  const { limits } = library;
  const [folder, setFolder] = useState<FolderState>("none");
  const [own, setOwn] = useState<ImportItem[]>([]);
  const [found, setFound] = useState<ImportItem[]>([]);
  /** How many of the found ones, from the first on, were compared with what is saved. Only those are shown. */
  const [checked, setChecked] = useState(0);
  /** SHA-256 of what was read; null for a file that could not be. */
  const [prints, setPrints] = useState<Record<string, string | null>>({});
  const [refused, setRefused] = useState<Record<string, string>>({});
  /** Added from here. They stay in the grid until the run is over: cells that leave under a finger get mispressed. */
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [showsKept, setShowsKept] = useState(false);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number; isWaiting: boolean } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  /** What the account can still store; unknown until told. */
  const [storageLeft, setStorageLeft] = useState(Infinity);
  const [sources] = useState(readStickerSources);
  const looked = useRef(new Set<string>());
  const run = useRef<{ isStopped: boolean } | null>(null);
  const urls = useRef<string[]>([]);
  const isOpen = useRef(true);
  /** The search that counts: a newer one replaces it. */
  const searches = useRef(0);
  const isRunning = !!progress;

  const { fresh, kept } = useMemo(() => {
    const hashes = hashesOf(library);
    const isKept = (id: string) => {
      const print = prints[id];
      return added.has(id) || (!!print && (hashes.has(print) || hashes.has(sources.get(print) ?? "")));
    };
    const seen = new Set<string>();
    const parts = { fresh: [] as ImportItem[], kept: new Set(own.filter((item) => isKept(item.id)).map((item) => item.id)) };
    for (const item of found.slice(0, checked)) {
      const print = prints[item.id];
      // Two apps, or two folders of one, have the same picture.
      if (print && seen.has(print)) continue;
      if (print) seen.add(print);
      const is = isKept(item.id);
      if (is) parts.kept.add(item.id);
      if (!is || showsKept || (isRunning && added.has(item.id))) parts.fresh.push(item);
    }
    return parts;
  }, [library, own, found, checked, prints, sources, added, showsKept, isRunning]);
  const items = useMemo(() => [...own, ...fresh], [own, fresh]);
  const stateOf = (id: string): ItemState | undefined => kept.has(id) ? "kept" : refused[id] ? { refused: refused[id] } : undefined;

  const readStorage = useCallback(async () => {
    const res = await getStorageUsage();
    if (isOpen.current && res.success && res.data) setStorageLeft(Math.max(0, res.data.quota_bytes - res.data.bytes_used));
  }, []);

  const dropFound = useCallback(() => {
    setFound([]);
    setChecked(0);
    setMarked((held) => new Set([...held].filter((id) => id.startsWith("file-"))));
  }, []);

  const search = useCallback(async () => {
    const mine = ++searches.current;
    const isLeft = () => !isOpen.current || searches.current !== mine;
    setFolder("searching");
    const files = await findStickers();
    if (isLeft() || files === "stopped") return;
    if (typeof files === "string") return setFolder(files === "denied" ? "none" : "failed");
    const seen = files.map(({ uri, size }): ImportItem => ({ id: uri, size, src: pictureSrc(uri), read: () => readFound(uri) }));
    dropFound();
    setFound(seen);
    setFolder("found");
    for (let from = 0; from < seen.length; from += CHECK_AT_ONCE) {
      const part = await fingerprintsOf(from, CHECK_AT_ONCE);
      if (isLeft() || part === "stopped") return;
      if (part === "denied") {
        dropFound();
        return setFolder("none");
      }
      // Unchecked ones are better than none; adding one that is saved already changes nothing.
      if (typeof part === "string") return setChecked(seen.length);
      setPrints((held) => ({ ...held, ...Object.fromEntries(part.map((print, i) => [seen[from + i].id, print])) }));
      setChecked(Math.min(from + CHECK_AT_ONCE, seen.length));
    }
  }, [dropFound]);

  const isFinder = !given;
  const first = useRef(given ?? []);
  useEffect(() => {
    isOpen.current = true;
    const made = urls.current;
    void readStorage();
    if (isFinder) {
      void isFolderAllowed().then((allowed) => { if (allowed && isOpen.current) void search(); });
    } else {
      const items = first.current.map(ownItem);
      made.push(...items.map((item) => item.src));
      setOwn(items);
      setMarked(new Set(items.map((item) => item.id)));
    }
    return () => {
      isOpen.current = false;
      if (run.current) run.current.isStopped = true;
      if (isFinder) void stopFinding();
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [isFinder, readStorage, search]);

  async function choose() {
    const failure = await chooseFolder();
    if (!failure) await search();
    else if (failure !== "cancelled") setFolder("failed");
  }

  async function forget() {
    searches.current++;
    await forgetFolder();
    dropFound();
    setFolder("none");
  }

  function addFiles(files: File[]) {
    const items = files.map(ownItem);
    urls.current.push(...items.map((item) => item.src));
    setOwn((held) => [...items, ...held]);
    // Chosen one by one already.
    setMarked((held) => new Set([...held, ...items.map((item) => item.id)]));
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

  const isSaved = (print: string) => {
    const hashes = hashesOf(useStickerStore.getState().library);
    return hashes.has(print) || hashes.has(sources.get(print) ?? "");
  };

  /** Called for what scrolls into view: whether it can be a sticker takes decoding it. */
  const look = useCallback(async (item: ImportItem) => {
    if (looked.current.has(item.id)) return;
    looked.current.add(item.id);
    let reason: string | undefined;
    try {
      const blob = await item.read();
      const picture = await readPicture(blob, limits);
      if ("refused" in picture) {
        reason = picture.refused;
      } else if (item.id.startsWith("file-")) {
        const print = await sha256(blob);
        if (!isOpen.current) return;
        setPrints((held) => ({ ...held, [item.id]: print }));
        const hashes = hashesOf(useStickerStore.getState().library);
        if (hashes.has(print) || hashes.has(sources.get(print) ?? "")) unmark(item.id);
      }
    } catch {
      reason = "stickerUnreadable";
    }
    if (!isOpen.current || !reason) return;
    const known = reason;
    setRefused((held) => ({ ...held, [item.id]: known }));
    unmark(item.id);
  }, [limits, sources]);

  /** The reason it was not added, "kept" when it is saved already, null when it is in. */
  async function addOne(item: ImportItem, mine: { isStopped: boolean }): Promise<string | null> {
    let blob: Blob;
    try {
      blob = await item.read();
    } catch {
      return "stickerUnreadable";
    }
    // As in the grid: one marked with the rest may not have been looked at yet.
    const print = prints[item.id] ?? await sha256(blob);
    if (isSaved(print)) return "kept";
    const picture = await readPicture(blob, limits).catch(() => ({ refused: "stickerInvalidImage" }));
    if ("refused" in picture) return picture.refused;
    if ("still" in picture && !isLargeEnough({ shape: "whole" }, picture, limits)) return "stickerDimensions";
    const sticker = "still" in picture ? await encodeSticker(picture, limits).catch(() => null) : picture.moving;
    if (!sticker) return "stickerTooLarge";
    const made = sticker === blob ? print : await sha256(sticker);
    if (isSaved(made)) {
      rememberStickerSource(print, made);
      return "kept";
    }
    for (;;) {
      const reason = await upload(sticker, null);
      if (!reason) rememberStickerSource(print, made);
      if (reason !== "stickerTooFast" || mine.isStopped) return reason;
      setProgress((held) => held && { ...held, isWaiting: true });
      await wait(TOO_FAST_WAIT_MS);
      if (mine.isStopped) return reason;
      setProgress((held) => held && { ...held, isWaiting: false });
    }
  }

  /** What could not be added stays marked, so a second press goes on from there. */
  async function add() {
    // What is saved last comes first there, so the newest goes last.
    const chosen = items.filter((item) => marked.has(item.id)).reverse();
    if (run.current || chosen.length === 0) return;
    const mine = { isStopped: false };
    run.current = mine;
    const counts: ImportResult = { added: 0, kept: 0, reasons: {} };
    let failuresInARow = 0;
    setResult(null);
    setProgress({ done: 0, total: chosen.length, isWaiting: false });
    await mapWithConcurrency(chosen, CONCURRENCY, async (item) => {
      if (mine.isStopped) return;
      const reason = await addOne(item, mine);
      if (!isOpen.current) return;
      if (!reason || reason === "kept") {
        failuresInARow = 0;
        if (reason) counts.kept++;
        else counts.added++;
        unmark(item.id);
        setAdded((held) => new Set(held).add(item.id));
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
  const markedBytes = items.reduce((sum, item) => sum + (marked.has(item.id) ? Math.min(item.size, limits.max_animated_bytes) : 0), 0);
  const addable = items.filter((item) => !stateOf(item.id));

  return {
    folder, items, marked, progress, result, stateOf, look, toggle, addFiles, choose, forget, search, add, stop,
    /** Set while the phone still compares what it found with what is saved. */
    checking: folder === "found" && checked < found.length ? { done: checked, total: found.length } : null,
    addable: addable.length,
    /** How many of the found ones are not offered, because they are saved. */
    keptCount: [...kept].filter((id) => !id.startsWith("file-")).length,
    showsKept, toggleKept: () => setShowsKept((shows) => !shows),
    clear: () => setMarked(new Set()),
    /** The newest that fit. */
    markAll: (room: number) => setMarked(new Set(addable.slice(0, room).map((item) => item.id))),
    hasStorage: markedBytes <= storageLeft,
  };
}
