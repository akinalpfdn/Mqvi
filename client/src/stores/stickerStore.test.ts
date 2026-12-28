/** The user's sticker packs: what a change on any device does to the copy held here. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sticker, StickerLibrary } from "../types";

const api = vi.hoisted(() => ({
  getStickers: vi.fn(), createStickerPack: vi.fn(), renameStickerPack: vi.fn(), deleteStickerPack: vi.fn(),
  orderStickerPacks: vi.fn(), orderStickers: vi.fn(), uploadSticker: vi.fn(), saveSticker: vi.fn(),
  moveSticker: vi.fn(), removeSticker: vi.fn(),
}));
vi.mock("../api/stickers", () => api);
const toast = vi.hoisted(() => vi.fn());
vi.mock("./toastStore", () => ({ useToastStore: { getState: () => ({ addToast: toast }) } }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { resetStickers, STICKER_MAX_AGE_MS, STICKER_READ_DELAY_MS, useStickerStore } from "./stickerStore";

const sticker = (id: string): Sticker => ({ id, file_url: `/f/${id}`, width: 100, height: 100, animated: false });
const held = (over: Partial<StickerLibrary> = {}): StickerLibrary => ({
  packs: [{ id: "p1", name: "One", stickers: ["a", "b", "c"].map(sticker) }, { id: "p2", name: "Two", stickers: [sticker("d")] }],
  recent: ["b", "a"], limits: {} as StickerLibrary["limits"], ...over,
});
const ok = <T,>(data?: T) => ({ success: true, httpStatus: 200, data });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const store = () => useStickerStore.getState();
const ids = (pack = 0) => store().library?.packs[pack].stickers.map((s) => s.id);
const settle = () => vi.advanceTimersByTimeAsync(STICKER_READ_DELAY_MS);

async function loaded(library = held()) {
  api.getStickers.mockResolvedValue(ok(library));
  store().ready(true);
  store().load();
  await vi.advanceTimersByTimeAsync(0);
  api.getStickers.mockClear();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  resetStickers();
});
afterEach(() => vi.useRealTimers());

describe("reading the packs", () => {
  it("should ask nothing until something needs them, then once", async () => {
    api.getStickers.mockResolvedValue(ok(held()));
    store().ready(true);
    store().changed();
    await settle();
    expect(api.getStickers).not.toHaveBeenCalled();
    store().load();
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    store().load();
    expect(api.getStickers).toHaveBeenCalledTimes(1);
    expect(store().library).toEqual(held());
  });

  it("should read once for a burst of changes, and again after a reconnect or once the links are old", async () => {
    await loaded();
    for (let i = 0; i < 40; i++) store().changed();
    await settle();
    expect(api.getStickers).toHaveBeenCalledTimes(1);
    store().ready(true);
    await settle();
    expect(api.getStickers).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(STICKER_MAX_AGE_MS + 1);
    store().load();
    expect(api.getStickers).toHaveBeenCalledTimes(3);
  });

  it("should throw away an answer that a change overtook, and ask again", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().changed();
    await settle();
    store().changed();
    slow.resolve(ok(held({ packs: [] })));
    await vi.advanceTimersByTimeAsync(0);
    expect(store().library?.packs).toHaveLength(2);
    api.getStickers.mockResolvedValue(ok(held({ recent: ["c"] })));
    await settle();
    expect(store().library?.recent).toEqual(["c"]);
  });

  it("should say it failed only with nothing to show, and recover by itself on the next connection", async () => {
    api.getStickers.mockResolvedValue({ success: false, httpStatus: 503 });
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().loadFailed).toBe(true);
    api.getStickers.mockResolvedValue(ok(held()));
    store().ready(true);
    await settle();
    expect(store()).toMatchObject({ loadFailed: false, library: held() });
    api.getStickers.mockResolvedValue({ success: false, httpStatus: 503 });
    store().changed();
    await settle();
    expect(store()).toMatchObject({ loadFailed: false, library: held() });
  });

  it("should leave nothing of one account to the next, an answer still on its way included", async () => {
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().ready(true);
    store().load();
    resetStickers();
    slow.resolve(ok(held()));
    await settle();
    expect(store()).toMatchObject({ available: false, library: null, loadFailed: false });
    api.getStickers.mockResolvedValue(ok(held({ recent: [] })));
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().library?.recent).toEqual([]);
  });
});

describe("changing the packs", () => {
  it("should show an own change at once, and not let a read from before it undo it", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().changed();
    await settle();
    api.removeSticker.mockResolvedValue(ok());
    expect(await store().removeSticker("p1", "b")).toBe(true);
    expect(ids()).toEqual(["a", "c"]);
    slow.resolve(ok(held()));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a", "c"]);
  });

  it("should keep the dragged order while it is being stored, and take the server's when that fails", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.orderStickers.mockReturnValueOnce(slow.promise);
    const ordered = store().orderStickers("p1", ["c", "a", "b"]);
    expect(ids()).toEqual(["c", "a", "b"]);
    store().changed();
    await settle();
    expect(api.getStickers).not.toHaveBeenCalled();
    slow.resolve({ success: false, httpStatus: 409 });
    expect(await ordered).toBe(false);
    expect(toast).toHaveBeenCalledWith("error", "chat:stickerFailed");
    await settle();
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("should move, save, upload, name, order and delete in the copy held here", async () => {
    await loaded();
    for (const call of Object.values(api)) call.mockResolvedValue(ok());
    api.uploadSticker.mockResolvedValue(ok(sticker("new")));
    api.saveSticker.mockResolvedValue(ok(sticker("d")));
    api.createStickerPack.mockResolvedValue(ok({ id: "p3", name: "Three", stickers: [] }));

    await store().moveSticker("p1", "a", "p2");
    expect([ids(0), ids(1)]).toEqual([["b", "c"], ["d", "a"]]);
    await store().upload("p1", new Blob());
    await store().upload("p1", new Blob());
    expect(ids(0)).toEqual(["b", "c", "new"]);
    await store().save("p1", { kind: "dm", message_id: "m" });
    expect(ids(0)).toEqual(["b", "c", "new", "d"]);
    expect(await store().createPack("Three")).toMatchObject({ id: "p3" });
    await store().renamePack("p3", "Third");
    await store().orderPacks(["p3", "p1", "p2"]);
    await store().deletePack("p1");
    expect(store().library?.packs.map((p) => p.name)).toEqual(["Third", "Two"]);
  });

  it.each([
    [{ code: "sticker_pack_full", httpStatus: 400 }, "stickerPackFull"],
    [{ code: "sticker_removed", httpStatus: 403 }, "stickerRemovedByAdmin"],
    [{ httpStatus: 413 }, "stickerQuota"],
    [{ httpStatus: 429 }, "stickerTooFast"],
    [{ httpStatus: 0 }, "stickerFailed"],
  ])("should name the reason of a refused upload %#", async (refusal, reason) => {
    await loaded();
    api.uploadSticker.mockResolvedValue({ success: false, ...refusal });
    expect(await store().upload("p1", new Blob())).toBe(reason);
    expect(toast).not.toHaveBeenCalled();
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("should put a sent sticker first among the recent ones, once, and never one that is not kept", async () => {
    await loaded();
    store().used("c");
    store().used("a");
    store().used("stranger");
    expect(store().library?.recent).toEqual(["a", "c", "b"]);
  });
});
