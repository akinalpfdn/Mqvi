/**
 * Sticker store — the signed-in user's saved stickers, the packs that group them, and the ones used last.
 *
 * The server numbers every change. A device that makes one gets its number and makes the same change to its copy, so it
 * reads nothing. The others are told the number and ask for what changed since theirs, which is a sticker or a pack or two. Everything
 * is read the first time, when something does not add up, and before the links to the pictures run out.
 */

import { create } from "zustand";
import i18n from "../i18n";
import * as stickerApi from "../api/stickers";
import type { APIResponse, Sticker, StickerChange, StickerLibrary, StickerNews, StickerPack } from "../types";
import type { StickerSource } from "../api/stickers";
import { useToastStore } from "./toastStore";

/** Forty added pictures announce forty changes: one read answers them all. */
export const STICKER_READ_DELAY_MS = 400;
/** The picker shows what is held and asks for news past this age: a sticker sent from another device moved up. */
export const STICKER_MAX_AGE_MS = 60_000;
/** A link to a picture lives for an hour at least. */
export const STICKER_LINK_AGE_MS = 50 * 60_000;
/** As many as the server keeps. */
const MAX_RECENT = 30;

type StickerState = {
  /** The connected server takes stickers. */
  available: boolean;
  library: StickerLibrary | null;
  /** The first read did not work, and nothing is held to show. */
  loadFailed: boolean;
  /** How often the socket came up: what failed to load while it was down is worth another try. */
  connections: number;
  /** Taken down by an admin while this app was open. Messages and lists read before still have the picture. */
  removedIds: ReadonlySet<string>;

  /** The socket is up: whether this server has stickers. Changes made meanwhile were not announced here. */
  ready: (available: boolean) => void;
  /** Has the library read if it is missing or old. */
  load: () => void;
  /** The library once it is there; null when it cannot be had. */
  loaded: () => Promise<StickerLibrary | null>;
  /** Told of a change made on any device, this one included. Without its numbers one may have been missed. */
  changed: (change?: Pick<StickerChange, "from" | "to">) => void;
  /** An admin took it down: it goes from everything on the screen. */
  takenDown: (stickerId: string) => void;
  /** An admin put it back. */
  putBack: (stickerId: string) => void;
  /** The user sent it, from this device or another. */
  used: (stickerId: string) => void;

  // Each resolves to whether the server took it; the reason it did not is on the screen by then.
  createPack: (name: string) => Promise<StickerPack | null>;
  renamePack: (packId: string, name: string) => Promise<boolean>;
  deletePack: (packId: string) => Promise<boolean>;
  orderPacks: (ids: string[]) => Promise<boolean>;
  orderStickers: (packId: string, ids: string[]) => Promise<boolean>;
  addToPack: (packId: string, stickerIds: string[]) => Promise<boolean>;
  /** They stay saved. */
  takeFromPack: (packId: string, stickerIds: string[]) => Promise<boolean>;
  /** Deletes them, out of every pack too. */
  remove: (stickerIds: string[]) => Promise<boolean>;
  /** Saves the sticker of a message. */
  save: (source: StickerSource) => Promise<boolean>;
  /**
   * Saves a picture, and puts it into a pack if one is named. Many can run at once, so the reason is returned for the
   * caller to say once. Null: added.
   */
  upload: (picture: Blob, packId: string | null) => Promise<string | null>;
  /** A sticker to send without saving it, or the reason there is none. */
  uploadToSend: (picture: Blob) => Promise<Sticker | string>;
};

type Edit = (library: StickerLibrary) => StickerLibrary;

const REASONS: Record<string, string> = {
  sticker_unavailable: "stickerUnavailable",
  sticker_removed: "stickerRemovedByAdmin",
  sticker_invalid_image: "stickerInvalidImage",
  sticker_too_large: "stickerTooLarge",
  sticker_dimensions: "stickerDimensions",
  sticker_too_long: "stickerTooLong",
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

const inPack = (packId: string, edit: (ids: string[]) => string[]): Edit => (library) => ({
  ...library, packs: library.packs.map((pack) => pack.id === packId ? { ...pack, sticker_ids: edit(pack.sticker_ids) } : pack),
});
const outOf = (gone: string[]) => {
  const ids = new Set(gone);
  return (id: string) => !ids.has(id);
};

/** Newest first. One that is there stays where it is. */
const saved = (sticker: Sticker): Edit => (library) =>
  findSticker(library, sticker.id) ? library : { ...library, stickers: [sticker, ...library.stickers] };
/** At the end of the pack; what is not saved, or in it already, is passed over, as the server does. */
const added = (packId: string, ids: string[]): Edit => (library) => inPack(packId, (held) =>
  [...new Set([...held, ...ids.filter((id) => findSticker(library, id))])])(library);
const removed = (ids: string[]): Edit => (library) => {
  const stays = outOf(ids);
  return {
    ...library, stickers: library.stickers.filter((s) => stays(s.id)),
    packs: library.packs.map((pack) => pack.sticker_ids.every(stays) ? pack : { ...pack, sticker_ids: pack.sticker_ids.filter(stays) }),
  };
};

/** Puts rows in the asked order; one the order does not name goes last. */
function inOrder<T>(rows: T[], ids: string[], idOf: (row: T) => string): T[] {
  const place = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (place.get(idOf(a)) ?? ids.length) - (place.get(idOf(b)) ?? ids.length));
}

/** By id, made once for each list: a user can have thousands, and every cell asks. */
const byId = new WeakMap<Sticker[], Map<string, Sticker>>();

export function findSticker(library: StickerLibrary | null, stickerId: string): Sticker | undefined {
  if (!library) return undefined;
  let map = byId.get(library.stickers);
  if (!map) byId.set(library.stickers, map = new Map(library.stickers.map((s) => [s.id, s])));
  return map.get(stickerId);
}

/** The stickers behind a list of ids: a pack's, or the recent ones. */
export function stickersOf(library: StickerLibrary, ids: string[]): Sticker[] {
  return ids.flatMap((id) => findSticker(library, id) ?? []);
}

/** The server said no and changed nothing. Any other failure may be a lost answer, or a copy that is behind. */
const REFUSED = new Set([400, 403, 413, 429]);

/** The held copy with the news put in; null when the news names a pack that neither has. */
function withNews(held: StickerLibrary | null, { full, gone, pack_order: order, ...news }: StickerNews): StickerLibrary | null {
  if (full) return news;
  const stays = outOf([...gone, ...news.stickers.map((s) => s.id)]);
  const stickers = [...news.stickers, ...(held?.stickers ?? []).filter((s) => stays(s.id))];
  const packs = new Map([...(held?.packs ?? []), ...news.packs].map((pack) => [pack.id, pack]));
  const listed = order.flatMap((id) => packs.get(id) ?? []);
  return listed.length === order.length ? { ...news, stickers, packs: listed } : null;
}

// Belongs to the signed-in session; resetStickers starts it over.
let session = {};
/** Counts this device's own edits: a read that began before one would undo it. */
let edits = 0;
let running = 0;
let reading = false;
let readAt = 0;
let linksAt = 0;
/** The highest revision another party told of since the last read began. */
let heard = 0;
/** A change may have gone unheard: the connection was down, or an answer was lost. */
let isUnsure = false;
/** The copy shows something the server refused; only everything puts that right. */
let needsAll = false;
/** Own changes by the revision they start from. Several run at once, and their answers come in any order. */
const answered = new Map<number, { to: number; edit: Edit }>();
/** Orders the user made, and the newest of them that the server has stored. */
let ordersMade = 0;
let orderStored = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export function resetStickers(): void {
  session = {};
  edits++;
  running = 0;
  reading = false;
  readAt = linksAt = heard = ordersMade = orderStored = 0;
  isUnsure = needsAll = false;
  answered.clear();
  clearTimeout(timer);
  timer = undefined;
  // A copy: the same object would tell nobody, and who waits for the library would wait for good.
  useStickerStore.setState({ ...useStickerStore.getInitialState() }, true);
}

export const useStickerStore = create<StickerState>((set, get) => {
  /** Whether the copy may differ from what the server has. */
  function isBehind() {
    const { library } = get();
    return !library || needsAll || isUnsure || heard > library.revision;
  }

  function readSoon() {
    clearTimeout(timer);
    // This device's own answer can have caught up with the event by then.
    timer = setTimeout(() => { if (isBehind()) void read(); }, STICKER_READ_DELAY_MS);
  }

  async function read() {
    clearTimeout(timer);
    // The change or the read that is running asks again when it is done.
    if (reading || running > 0) return;
    const mine = session;
    const at = edits;
    const held = get().library;
    const isAll = !held || needsAll || Date.now() - linksAt > STICKER_LINK_AGE_MS;
    reading = true;
    // From here on they speak of what this answer may not have yet.
    heard = 0;
    isUnsure = needsAll = false;
    if (get().loadFailed) set({ loadFailed: false });
    const res = await stickerApi.getStickers(isAll ? undefined : held.revision);
    if (mine !== session) return;
    reading = false;
    const isOvertaken = edits !== at;
    if (isOvertaken || !res.success || !res.data) {
      isUnsure = true;
      needsAll ||= isAll && !!held;
      if (isOvertaken) settle();
      else if (!held) set({ loadFailed: true });
      return;
    }
    const library = withNews(held, res.data);
    if (!library) {
      needsAll = true;
      return readSoon();
    }
    readAt = Date.now();
    if (res.data.full) linksAt = readAt;
    answered.clear();
    set({ library, loadFailed: false });
    settle();
  }

  /** With nothing of its own on the way: is the copy what the server has? */
  function settle() {
    if (running > 0) return;
    // An own change that does not follow on: another device's came in between.
    if (answered.size > 0) isUnsure = true;
    answered.clear();
    if (isBehind()) readSoon();
  }

  function edit(change: Edit) {
    const { library } = get();
    edits++;
    if (library) set({ library: change(library) });
  }

  /** Makes the server's changes to the copy, each only on the revision it was made on. */
  function follow({ from, to }: StickerChange, change: Edit) {
    if (from !== to) answered.set(from, { to, edit: change });
    for (;;) {
      const { library } = get();
      const next = library && answered.get(library.revision);
      if (!library || !next) return;
      answered.delete(library.revision);
      set({ library: { ...next.edit(library), revision: next.to } });
    }
  }

  /** `before` shows while the server is asked, `after` once it agreed. */
  async function run(ask: () => Promise<APIResponse<StickerChange>>, { before, after }: { before?: Edit; after?: (data: StickerChange) => Edit }) {
    const mine = session;
    running++;
    edits++;
    if (before) edit(before);
    const res = await ask();
    if (mine !== session) return null;
    running--;
    edits++;
    if (res.success && res.data) follow(res.data, after?.(res.data) ?? ((library) => library));
    else if (before) needsAll = true;
    else if (!REFUSED.has(res.httpStatus ?? 0)) isUnsure = true;
    settle();
    return res;
  }

  /** Shows the order at once. Stored the other way round, two of them leave the older one, which is not what is shown. */
  function ordered(before: Edit): Parameters<typeof run>[1] {
    const made = ++ordersMade;
    return {
      before,
      after: () => (library) => {
        if (made < orderStored) needsAll = true;
        orderStored = Math.max(orderStored, made);
        return library;
      },
    };
  }

  /** `run`, telling the user when it was refused. */
  async function change(ask: () => Promise<APIResponse<StickerChange>>, shown: Parameters<typeof run>[1]) {
    const res = await run(ask, shown);
    if (res && !res.success) useToastStore.getState().addToast("error", i18n.t(`chat:${stickerFailure(res)}`));
    return res?.success ? res : null;
  }

  return {
    available: false,
    library: null,
    loadFailed: false,
    connections: 0,
    removedIds: new Set(),

    ready: (available) => {
      set((held) => ({ available, connections: held.connections + 1 }));
      if (available) get().changed();
    },

    load: () => {
      if (isBehind() || Date.now() - readAt > STICKER_MAX_AGE_MS) void read();
    },

    loaded: () => {
      if (get().library) return Promise.resolve(get().library);
      return new Promise((resolve) => {
        const mine = session;
        const stop = useStickerStore.subscribe((state) => {
          if (!state.library && !state.loadFailed && mine === session) return;
          stop();
          resolve(mine === session ? state.library : null);
        });
        // One that failed before starts over; its state changes either way.
        void read();
      });
    },

    changed: (change) => {
      const { library, loadFailed } = get();
      if (change) heard = Math.max(heard, change.to);
      else isUnsure = true;
      // Nothing asked for it yet: the first picker reads it.
      if (library || loadFailed) settle();
    },

    takenDown: (stickerId) => set(({ removedIds }) => ({ removedIds: new Set(removedIds).add(stickerId) })),

    putBack: (stickerId) => set(({ removedIds }) => ({ removedIds: new Set([...removedIds].filter((id) => id !== stickerId)) })),

    used: (stickerId) => {
      if (!findSticker(get().library, stickerId)) return;
      edit((library) => ({ ...library, recent: [stickerId, ...library.recent.filter((id) => id !== stickerId)].slice(0, MAX_RECENT) }));
    },

    createPack: async (name) => {
      const res = await change(() => stickerApi.createStickerPack(name), {
        after: ({ pack }) => (library) => pack ? { ...library, packs: [...library.packs, pack] } : library,
      });
      return res?.data?.pack ?? null;
    },

    renamePack: async (packId, name) => !!await change(() => stickerApi.renameStickerPack(packId, name), {
      after: () => (library) => ({ ...library, packs: library.packs.map((p) => p.id === packId ? { ...p, name } : p) }),
    }),

    deletePack: async (packId) => !!await change(() => stickerApi.deleteStickerPack(packId), {
      after: () => (library) => ({ ...library, packs: library.packs.filter((p) => p.id !== packId) }),
    }),

    orderPacks: async (ids) => !!await change(() => stickerApi.orderStickerPacks(ids),
      ordered((library) => ({ ...library, packs: inOrder(library.packs, ids, (p) => p.id) }))),

    orderStickers: async (packId, ids) => !!await change(() => stickerApi.orderStickers(packId, ids),
      ordered(inPack(packId, (held) => inOrder(held, ids, (id) => id)))),

    addToPack: async (packId, ids) => !!await change(() => stickerApi.addToStickerPack(packId, ids), { after: () => added(packId, ids) }),

    takeFromPack: async (packId, ids) => !!await change(() => stickerApi.takeFromStickerPack(packId, ids), {
      after: () => inPack(packId, (held) => held.filter(outOf(ids))),
    }),

    remove: async (ids) => !!await change(() => stickerApi.removeStickers(ids), { after: () => removed(ids) }),

    save: async (source) => !!await change(() => stickerApi.saveSticker(source), {
      after: ({ sticker }) => sticker ? saved(sticker) : (library) => library,
    }),

    upload: async (picture, packId) => {
      const res = await run(() => stickerApi.uploadSticker(picture, packId), {
        after: ({ sticker }) => (library) => {
          if (!sticker) return library;
          const next = saved(sticker)(library);
          return packId ? added(packId, [sticker.id])(next) : next;
        },
      });
      return !res || res.success ? null : stickerFailure(res);
    },

    uploadToSend: async (picture) => {
      const res = await stickerApi.uploadOutgoingSticker(picture);
      return res.success && res.data ? res.data : stickerFailure(res);
    },
  };
});
