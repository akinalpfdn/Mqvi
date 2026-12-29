/** The user's stickers: what a change on any device does to the copy held here. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Sticker, StickerLibrary, StickerNews } from "../types";

const api = vi.hoisted(() => ({
  getStickers: vi.fn(), createStickerPack: vi.fn(), renameStickerPack: vi.fn(), deleteStickerPack: vi.fn(),
  orderStickerPacks: vi.fn(), orderStickers: vi.fn(), uploadSticker: vi.fn(), saveSticker: vi.fn(),
  addToStickerPack: vi.fn(), takeFromStickerPack: vi.fn(), removeStickers: vi.fn(), uploadOutgoingSticker: vi.fn(),
}));
vi.mock("../api/stickers", () => api);
const toast = vi.hoisted(() => vi.fn());
vi.mock("./toastStore", () => ({ useToastStore: { getState: () => ({ addToast: toast }) } }));
vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { resetStickers, STICKER_LINK_AGE_MS, STICKER_MAX_AGE_MS, STICKER_READ_DELAY_MS, stickersOf, useStickerStore } from "./stickerStore";

const sticker = (id: string): Sticker => ({ id, file_url: `/f/${id}`, width: 100, height: 100, animated: false });
const held = (over: Partial<StickerLibrary> = {}): StickerLibrary => ({
  revision: 10,
  stickers: ["e", "d", "c", "b", "a"].map(sticker),
  packs: [{ id: "p1", name: "One", sticker_ids: ["a", "b", "c"] }, { id: "p2", name: "Two", sticker_ids: ["d"] }],
  recent: ["b", "a"], limits: {} as StickerLibrary["limits"], ...over,
});
const ok = <T,>(data?: T) => ({ success: true, httpStatus: 200, data });
/** What the server answers with everything in it. */
const everything = (library: StickerLibrary = held()): { success: boolean; httpStatus: number; data: StickerNews } =>
  ({ success: true, httpStatus: 200, data: { ...library, full: true, gone: [], pack_order: library.packs.map((p) => p.id) } });
/** And with only what changed. */
const news = (revision: number, over: Partial<StickerNews> = {}) =>
  ({ success: true, httpStatus: 200, data: { ...held(), revision, full: false, stickers: [], gone: [], pack_order: ["p1", "p2"], packs: [], ...over } });
const took = (from: number, to = from + 1, over = {}) => ok({ from, to, ...over });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const store = () => useStickerStore.getState();
const ids = (pack = 0) => store().library?.packs[pack].sticker_ids;
const savedIds = () => store().library?.stickers.map((s) => s.id).join("");
const settle = () => vi.advanceTimersByTimeAsync(STICKER_READ_DELAY_MS);

async function loaded(library = held()) {
  api.getStickers.mockResolvedValue(everything(library));
  store().ready(true);
  store().load();
  await vi.advanceTimersByTimeAsync(0);
  await settle();
  api.getStickers.mockClear();
  api.getStickers.mockImplementation(async (since?: number) => since ? news(since) : everything(library));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  resetStickers();
});
afterEach(() => vi.useRealTimers());

describe("reading the packs", () => {
  it("should ask nothing until something needs them, then once", async () => {
    api.getStickers.mockResolvedValue(everything());
    store().ready(true);
    store().changed({ from: 3, to: 4 });
    await settle();
    expect(api.getStickers).not.toHaveBeenCalled();
    store().load();
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    store().load();
    expect(api.getStickers).toHaveBeenCalledTimes(1);
    expect(store().library).toEqual(held());
  });

  it("should ask only for what came after its own revision, once for a burst, and put it in", async () => {
    await loaded();
    api.getStickers.mockResolvedValue(news(50, { pack_order: ["p2", "p1"], packs: [{ id: "p2", name: "New", sticker_ids: [] }], recent: ["c"] }));
    for (let to = 11; to <= 50; to++) store().changed({ from: to - 1, to });
    await settle();
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[10]]);
    expect(store().library).toEqual(held({ revision: 50, recent: ["c"], packs: [{ id: "p2", name: "New", sticker_ids: [] }, held().packs[0]] }));
    store().changed({ from: 49, to: 50 });
    await settle();
    expect(api.getStickers).toHaveBeenCalledTimes(1);
  });

  it("should put in what was saved elsewhere, newest first, and take out what was deleted", async () => {
    await loaded();
    // b was deleted and saved again; c is gone, and p1 lost it.
    api.getStickers.mockResolvedValue(news(20, { stickers: ["g", "b", "f"].map(sticker), gone: ["c"], packs: [{ id: "p1", name: "One", sticker_ids: ["a", "f"] }] }));
    store().changed({ from: 10, to: 20 });
    await settle();
    expect(savedIds()).toBe("gbfeda");
    expect([ids(0), ids(1)]).toEqual([["a", "f"], ["d"]]);
    const { library } = store();
    expect(library && stickersOf(library, ["f", "c", "a"]).map((s) => s.id)).toEqual(["f", "a"]);
    expect(library).not.toHaveProperty("gone");
  });

  it("should drop a pack that is no longer listed, and read everything when one is missing here", async () => {
    await loaded();
    api.getStickers.mockResolvedValueOnce(news(11, { pack_order: ["p2"] }));
    store().changed({ from: 10, to: 11 });
    await settle();
    expect(store().library?.packs.map((p) => p.id)).toEqual(["p2"]);
    api.getStickers.mockClear();
    api.getStickers.mockResolvedValueOnce(news(12, { pack_order: ["p2", "p7"] })).mockResolvedValueOnce(everything(held({ revision: 12 })));
    store().changed({ from: 11, to: 12 });
    await settle();
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[11], [undefined]]);
    expect(store().library).toEqual(held({ revision: 12 }));
  });

  it("should ask again for what it was told of while an answer was on its way", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().changed({ from: 10, to: 11 });
    await settle();
    store().changed({ from: 11, to: 12 });
    slow.resolve(news(11));
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[10], [11]]);
  });

  it("should not ask for ever for a number the server no longer has", async () => {
    await loaded();
    store().changed({ from: 14, to: 15 });
    // It was put back to an older copy in the meantime.
    api.getStickers.mockImplementation(async () => everything(held({ revision: 4 })));
    await settle();
    await vi.advanceTimersByTimeAsync(STICKER_READ_DELAY_MS * 5);
    expect(api.getStickers).toHaveBeenCalledTimes(1);
    expect(store().library?.revision).toBe(4);
  });

  it("should ask after a reconnect, also one in the middle of an answer, and when the picker opens on an old copy", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().ready(true);
    await settle();
    store().ready(true);
    slow.resolve(news(10));
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(api.getStickers).toHaveBeenCalledTimes(2);
    store().load();
    expect(api.getStickers).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(STICKER_MAX_AGE_MS + 1);
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.getStickers.mock.calls).toEqual([[10], [10], [10]]);
  });

  it("should read everything before the links to the pictures run out", async () => {
    await loaded();
    await vi.advanceTimersByTimeAsync(STICKER_LINK_AGE_MS + 1);
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.getStickers.mock.calls).toEqual([[undefined]]);
  });

  it("should say it failed only with nothing to show, and recover by itself on the next connection", async () => {
    api.getStickers.mockResolvedValue({ success: false, httpStatus: 503 });
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().loadFailed).toBe(true);
    api.getStickers.mockResolvedValue(everything());
    store().ready(true);
    await settle();
    expect(store()).toMatchObject({ loadFailed: false, library: held() });
    api.getStickers.mockResolvedValue({ success: false, httpStatus: 503 });
    store().changed({ from: 10, to: 11 });
    await settle();
    expect(store()).toMatchObject({ loadFailed: false, library: held() });
    api.getStickers.mockClear().mockResolvedValue(news(11));
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().library?.revision).toBe(11);
  });

  it("should leave nothing of one account to the next, an answer still on its way included", async () => {
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().ready(true);
    store().load();
    resetStickers();
    slow.resolve(everything());
    await settle();
    expect(store()).toMatchObject({ available: false, library: null, loadFailed: false });
    api.getStickers.mockResolvedValue(everything(held({ recent: [] })));
    store().load();
    await vi.advanceTimersByTimeAsync(0);
    expect(store().library?.recent).toEqual([]);
  });
});

describe("changing them", () => {
  it("should save, group, name, order and delete without reading anything again, its own events included", async () => {
    await loaded();
    api.addToStickerPack.mockResolvedValue(took(10, 13));
    api.uploadSticker.mockResolvedValueOnce(took(13, 14, { sticker: sticker("f") })).mockResolvedValueOnce(took(14, 14, { sticker: sticker("f") }))
      .mockResolvedValueOnce(took(14, 15, { sticker: sticker("g") }));
    api.saveSticker.mockResolvedValueOnce(took(15, 16, { sticker: sticker("h") })).mockResolvedValueOnce(took(16, 16, { sticker: sticker("a") }));
    api.takeFromStickerPack.mockResolvedValue(took(16));
    api.removeStickers.mockResolvedValue(took(17, 21));
    api.createStickerPack.mockResolvedValue(took(21, 22, { pack: { id: "p3", name: "Three", sticker_ids: [] } }));
    api.renameStickerPack.mockResolvedValue(took(22));
    api.orderStickerPacks.mockResolvedValue(took(23, 26));
    api.deleteStickerPack.mockResolvedValue(took(26));

    store().changed({ from: 10, to: 13 }); // the event, before the answer
    // What is there already or not saved is passed over.
    await store().addToPack("p2", ["a", "d", "stranger", "e", "a"]);
    expect(ids(1)).toEqual(["d", "a", "e"]);
    await store().upload(new Blob(), "p1");
    await store().upload(new Blob(), "p1");
    await store().upload(new Blob(), null);
    expect([savedIds(), ids(0)]).toEqual(["gfedcba", ["a", "b", "c", "f"]]);
    await store().save({ kind: "dm", message_id: "m" });
    await store().save({ kind: "dm", message_id: "m2" });
    expect(savedIds()).toBe("hgfedcba");
    await store().takeFromPack("p1", ["b", "f"]);
    expect([savedIds(), ids(0)]).toEqual(["hgfedcba", ["a", "c"]]);
    await store().remove(["a", "g"]);
    expect([savedIds(), ids(0), ids(1)]).toEqual(["hfedcb", ["c"], ["d", "e"]]);
    expect(await store().createPack("Three")).toMatchObject({ id: "p3" });
    await store().renamePack("p3", "Third");
    await store().orderPacks(["p3", "p1", "p2"]);
    await store().deletePack("p1");
    store().changed({ from: 26, to: 27 });
    await settle();
    expect(store().library?.packs.map((p) => p.name)).toEqual(["Third", "Two"]);
    expect(savedIds()).toBe("hfedcb");
    expect(store().library?.revision).toBe(27);
    expect(api.getStickers).not.toHaveBeenCalled();
  });

  it("should do nothing with an answer to the account that signed out", async () => {
    await loaded();
    const [stored, refused] = [deferred<unknown>(), deferred<unknown>()];
    api.removeStickers.mockReturnValueOnce(stored.promise).mockReturnValueOnce(refused.promise);
    const asked = [store().remove(["a"]), store().remove(["b"])];
    resetStickers();
    await loaded();
    stored.resolve(took(10));
    refused.resolve({ success: false, httpStatus: 429 });
    expect(await Promise.all(asked)).toEqual([false, false]);
    expect([ids(), store().library?.revision]).toEqual([["a", "b", "c"], 10]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("should put answers that come out of order in the server's order", async () => {
    await loaded();
    const answers = [deferred<unknown>(), deferred<unknown>(), deferred<unknown>()];
    for (const answer of answers) api.uploadSticker.mockReturnValueOnce(answer.promise);
    const uploads = answers.map(() => store().upload(new Blob(), "p1"));
    answers[0].resolve(took(12, 13, { sticker: sticker("third") }));
    answers[1].resolve(took(10, 11, { sticker: sticker("first") }));
    answers[2].resolve(took(11, 12, { sticker: sticker("second") }));
    await Promise.all(uploads);
    await settle();
    expect(ids()).toEqual(["a", "b", "c", "first", "second", "third"]);
    expect(api.getStickers).not.toHaveBeenCalled();
  });

  it("should ask for what another device did in between, and have its own change with it", async () => {
    await loaded();
    api.removeStickers.mockResolvedValue(took(11));
    api.getStickers.mockResolvedValue(news(12, { gone: ["b"], packs: [{ id: "p1", name: "Renamed", sticker_ids: ["a", "c"] }] }));
    expect(await store().remove(["b"])).toBe(true);
    expect(store().library?.revision).toBe(10);
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[10]]);
    expect(store().library?.packs[0]).toMatchObject({ name: "Renamed" });
    expect(ids()).toEqual(["a", "c"]);
  });

  it("should not let a read from before an own change undo it", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.getStickers.mockReturnValueOnce(slow.promise);
    store().ready(true);
    await settle();
    api.removeStickers.mockResolvedValue(took(10));
    expect(await store().remove(["b"])).toBe(true);
    slow.resolve(everything());
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a", "c"]);
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[10], [11]]);
    expect(ids()).toEqual(["a", "c"]);
  });

  it("should keep the dragged order while it is being stored, and read everything when that fails", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.orderStickers.mockReturnValueOnce(slow.promise);
    const ordered = store().orderStickers("p1", ["c", "a", "b"]);
    expect(ids()).toEqual(["c", "a", "b"]);
    store().changed({ from: 10, to: 11 });
    await settle();
    expect(api.getStickers).not.toHaveBeenCalled();
    slow.resolve({ success: false, httpStatus: 429 });
    expect(await ordered).toBe(false);
    expect(toast).toHaveBeenCalledWith("error", "chat:stickerTooFast");
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[undefined]]);
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("should read everything when the server stored two orders the other way round, and nothing when it did not", async () => {
    await loaded();
    const orders = async (first: ReturnType<typeof took>, second: ReturnType<typeof took>) => {
      const slow = deferred<unknown>();
      api.orderStickers.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(second);
      const older = store().orderStickers("p1", ["c", "a", "b"]);
      await store().orderStickers("p1", ["b", "a", "c"]);
      slow.resolve(first);
      await older;
      expect(ids()).toEqual(["b", "a", "c"]);
      await settle();
    };
    await orders(took(10), took(11));
    expect(api.getStickers).not.toHaveBeenCalled();
    await orders(took(13), took(12));
    expect(api.getStickers.mock.calls).toEqual([[undefined]]);
  });

  it("should group a sticker that an earlier change, not answered yet, saved", async () => {
    await loaded();
    const slow = deferred<unknown>();
    api.uploadSticker.mockReturnValue(slow.promise);
    api.addToStickerPack.mockResolvedValue(took(11));
    const uploaded = store().upload(new Blob(), null);
    await store().addToPack("p2", ["f"]);
    slow.resolve(took(10, 11, { sticker: sticker("f") }));
    await uploaded;
    expect(ids(1)).toEqual(["d", "f"]);
  });

  it("should ask what became of a change whose answer was lost, but not after a plain refusal", async () => {
    await loaded();
    api.removeStickers.mockResolvedValueOnce({ success: false, httpStatus: 0 });
    await store().remove(["b"]);
    await settle();
    expect(api.getStickers.mock.calls).toEqual([[10]]);
    api.uploadSticker.mockResolvedValue({ success: false, httpStatus: 400, code: "sticker_limit" });
    await store().upload(new Blob(), "p1");
    await settle();
    expect(api.getStickers).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ code: "sticker_limit", httpStatus: 400 }, "stickerLimit"],
    [{ code: "sticker_removed", httpStatus: 403 }, "stickerRemovedByAdmin"],
    [{ httpStatus: 413 }, "stickerQuota"],
    [{ httpStatus: 429 }, "stickerTooFast"],
    [{ httpStatus: 0 }, "stickerFailed"],
  ])("should name the reason of a refused upload %#", async (refusal, reason) => {
    await loaded();
    api.uploadSticker.mockResolvedValue({ success: false, ...refusal });
    expect(await store().upload(new Blob(), "p1")).toBe(reason);
    expect(toast).not.toHaveBeenCalled();
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  it("should put a sent sticker first among the recent ones, once, and never one that is not saved", async () => {
    await loaded();
    store().used("c");
    store().used("a");
    store().used("stranger");
    expect(store().library?.recent).toEqual(["a", "c", "b"]);
  });
});

describe("a sticker that is sent and not saved", () => {
  it("should leave the library alone, and say why it was refused", async () => {
    await loaded();
    api.uploadOutgoingSticker.mockResolvedValueOnce(ok(sticker("k"))).mockResolvedValueOnce({ success: false, httpStatus: 403, code: "sticker_removed" });
    expect(await store().uploadToSend(new Blob())).toEqual(sticker("k"));
    expect(await store().uploadToSend(new Blob())).toBe("stickerRemovedByAdmin");
    await settle();
    expect(store().library).toEqual(held());
    expect(api.getStickers).not.toHaveBeenCalled();
  });

  it("should wait for the limits of a library that is not here yet, and not for one that cannot be had", async () => {
    api.getStickers.mockResolvedValueOnce({ success: false, httpStatus: 503 }).mockResolvedValue(everything());
    const first = store().loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(await first).toBeNull();
    const second = store().loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(await second).toEqual(held());
    expect(await store().loaded()).toEqual(held());
    expect(api.getStickers).toHaveBeenCalledTimes(2);
    resetStickers();
    api.getStickers.mockReturnValue(new Promise(() => {}));
    const third = store().loaded();
    resetStickers();
    expect(await third).toBeNull();
  });
});
