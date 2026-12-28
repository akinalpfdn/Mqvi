/**
 * Sticker store — the signed-in user's own packs and the stickers used last.
 *
 * Every device of the user is told that something changed, not what, so the library is read again after each change.
 * This device's own changes show at once. A read that such a change overtook is thrown away and asked again.
 */

import { create } from "zustand";
import i18n from "../i18n";
import * as stickerApi from "../api/stickers";
import type { APIResponse, Sticker, StickerLibrary, StickerPack } from "../types";
import type { StickerSource } from "../api/stickers";
import { useToastStore } from "./toastStore";

/** Forty added pictures announce forty changes: one read answers them all. */
export const STICKER_READ_DELAY_MS = 400;
/** The picker shows what is held and reads again past this age: links to the pictures run out. */
export const STICKER_MAX_AGE_MS = 5 * 60_000;
/** As many as the server keeps. */
const MAX_RECENT = 30;

type StickerState = {
  /** The connected server takes stickers. */
  available: boolean;
  library: StickerLibrary | null;
  /** The first read did not work, and nothing is held to show. */
  loadFailed: boolean;

  /** The socket is up: whether this server has stickers. Changes made meanwhile were not announced here. */
  ready: (available: boolean) => void;
  /** Has the library read if it is missing or old. */
  load: () => void;
  changed: () => void;
  /** The user sent it, from this device or another. */
  used: (stickerId: string) => void;

  // Each resolves to whether the server took it; the reason it did not is on the screen by then.
  createPack: (name: string) => Promise<StickerPack | null>;
  renamePack: (packId: string, name: string) => Promise<boolean>;
  deletePack: (packId: string) => Promise<boolean>;
  orderPacks: (ids: string[]) => Promise<boolean>;
  orderStickers: (packId: string, ids: string[]) => Promise<boolean>;
  moveSticker: (packId: string, stickerId: string, toPackId: string) => Promise<boolean>;
  removeSticker: (packId: string, stickerId: string) => Promise<boolean>;
  save: (packId: string, source: StickerSource) => Promise<boolean>;
  /** Many can run at once, so the reason is returned for the caller to say once. Null: added. */
  upload: (packId: string, picture: Blob) => Promise<string | null>;
};

type Edit = (library: StickerLibrary) => StickerLibrary;

const REASONS: Record<string, string> = {
  sticker_unavailable: "stickerUnavailable",
  sticker_removed: "stickerRemovedByAdmin",
  sticker_invalid_image: "stickerInvalidImage",
  sticker_too_large: "stickerTooLarge",
  sticker_dimensions: "stickerDimensions",
  sticker_too_long: "stickerTooLong",
  sticker_pack_full: "stickerPackFull",
  sticker_limit: "stickerLimit",
  sticker_pack_limit: "stickerPackLimit",
  upload_infected: "uploadRejectedInfected",
  upload_scan_unavailable: "uploadScanUnavailable",
};

/** The chat text that says why a sticker request was refused. */
export function stickerFailure(res: Pick<APIResponse, "code" | "httpStatus">): string {
  const known = res.code && REASONS[res.code];
  if (known) return known;
  if (res.httpStatus === 413) return "stickerQuota";
  return res.httpStatus === 429 ? "stickerTooFast" : "stickerFailed";
}

const inPack = (packId: string, edit: (stickers: Sticker[]) => Sticker[]): Edit => (library) => ({
  ...library, packs: library.packs.map((pack) => pack.id === packId ? { ...pack, stickers: edit(pack.stickers) } : pack),
});
const without = (stickerId: string) => (stickers: Sticker[]) => stickers.filter((s) => s.id !== stickerId);
const withSticker = (sticker: Sticker) => (stickers: Sticker[]) =>
  stickers.some((s) => s.id === sticker.id) ? stickers : [...stickers, sticker];

/** Puts rows in the asked order; one the order does not name goes last. */
function inOrder<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (place.get(a.id) ?? ids.length) - (place.get(b.id) ?? ids.length));
}

export function findSticker(library: StickerLibrary | null, stickerId: string): { pack: StickerPack; sticker: Sticker } | undefined {
  for (const pack of library?.packs ?? []) {
    const sticker = pack.stickers.find((s) => s.id === stickerId);
    if (sticker) return { pack, sticker };
  }
  return undefined;
}

// Belongs to the signed-in session; resetStickers starts it over.
let session = {};
let revision = 0;
let running = 0;
let reading = false;
let readAt = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export function resetStickers(): void {
  session = {};
  revision++;
  running = 0;
  reading = false;
  readAt = 0;
  clearTimeout(timer);
  timer = undefined;
  useStickerStore.setState(useStickerStore.getInitialState(), true);
}

export const useStickerStore = create<StickerState>((set, get) => {
  function readSoon() {
    clearTimeout(timer);
    timer = setTimeout(() => void read(), STICKER_READ_DELAY_MS);
  }

  async function read() {
    clearTimeout(timer);
    // The change or the read that is running asks again when it is done.
    if (reading || running > 0) return;
    const mine = session;
    const at = revision;
    reading = true;
    if (get().loadFailed) set({ loadFailed: false });
    const res = await stickerApi.getStickers();
    if (mine !== session) return;
    reading = false;
    if (revision !== at) {
      if (running === 0) readSoon();
      return;
    }
    if (res.success && res.data) {
      readAt = Date.now();
      set({ library: res.data, loadFailed: false });
    } else if (!get().library) {
      set({ loadFailed: true });
    }
  }

  function edit(change: Edit) {
    const { library } = get();
    revision++;
    if (library) set({ library: change(library) });
  }

  /** `before` shows while the server is asked, `after` once it agreed. */
  async function run<T>(ask: () => Promise<APIResponse<T>>, { before, after }: { before?: Edit; after?: (data: T | undefined) => Edit }) {
    const mine = session;
    running++;
    revision++;
    if (before) edit(before);
    const res = await ask();
    if (mine !== session) return null;
    running--;
    revision++;
    if (res.success && after) edit(after(res.data));
    readSoon();
    return res;
  }

  /** The same, telling the user when it was refused. */
  async function change<T>(ask: () => Promise<APIResponse<T>>, edits: Parameters<typeof run<T>>[1]) {
    const res = await run(ask, edits);
    if (res && !res.success) useToastStore.getState().addToast("error", i18n.t(`chat:${stickerFailure(res)}`));
    return res?.success ? res : null;
  }

  return {
    available: false,
    library: null,
    loadFailed: false,

    ready: (available) => {
      set({ available });
      if (available) get().changed();
    },

    load: () => {
      if (!get().library || Date.now() - readAt > STICKER_MAX_AGE_MS) void read();
    },

    changed: () => {
      revision++;
      // Nothing asked for it yet: the first picker reads it.
      if (get().library || get().loadFailed || reading) readSoon();
    },

    used: (stickerId) => {
      if (!findSticker(get().library, stickerId)) return;
      edit((library) => ({ ...library, recent: [stickerId, ...library.recent.filter((id) => id !== stickerId)].slice(0, MAX_RECENT) }));
    },

    createPack: async (name) => {
      const res = await change(() => stickerApi.createStickerPack(name), {
        after: (pack) => (library) => pack ? { ...library, packs: [...library.packs, pack] } : library,
      });
      return res?.data ?? null;
    },

    renamePack: async (packId, name) => !!await change(() => stickerApi.renameStickerPack(packId, name), {
      after: () => (library) => ({ ...library, packs: library.packs.map((p) => p.id === packId ? { ...p, name } : p) }),
    }),

    deletePack: async (packId) => !!await change(() => stickerApi.deleteStickerPack(packId), {
      after: () => (library) => ({ ...library, packs: library.packs.filter((p) => p.id !== packId) }),
    }),

    orderPacks: async (ids) => !!await change(() => stickerApi.orderStickerPacks(ids), {
      before: (library) => ({ ...library, packs: inOrder(library.packs, ids) }),
    }),

    orderStickers: async (packId, ids) => !!await change(() => stickerApi.orderStickers(packId, ids), {
      before: inPack(packId, (stickers) => inOrder(stickers, ids)),
    }),

    moveSticker: async (packId, stickerId, toPackId) => {
      const moved = get().library?.packs.find((p) => p.id === packId)?.stickers.find((s) => s.id === stickerId);
      return !!await change(() => stickerApi.moveSticker(packId, stickerId, toPackId), {
        after: () => (library) => {
          const left = inPack(packId, without(stickerId))(library);
          return moved ? inPack(toPackId, withSticker(moved))(left) : left;
        },
      });
    },

    removeSticker: async (packId, stickerId) => !!await change(() => stickerApi.removeSticker(packId, stickerId), {
      after: () => inPack(packId, without(stickerId)),
    }),

    save: async (packId, source) => !!await change(() => stickerApi.saveSticker(packId, source), {
      after: (sticker) => sticker ? inPack(packId, withSticker(sticker)) : (library) => library,
    }),

    upload: async (packId, picture) => {
      const res = await run(() => stickerApi.uploadSticker(packId, picture), {
        after: (sticker) => sticker ? inPack(packId, withSticker(sticker)) : (library) => library,
      });
      return !res || res.success ? null : stickerFailure(res);
    },
  };
});
