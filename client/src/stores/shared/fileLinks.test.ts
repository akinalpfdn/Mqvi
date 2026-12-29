import { afterEach, beforeEach, expect, it, vi } from "vitest";

const syncs = vi.hoisted(() => ({ channels: vi.fn(), dms: vi.fn() }));
vi.mock("../channelSync", () => ({ channelSync: { renew: syncs.channels }, HINT_SPREAD_MS: 3000 }));
vi.mock("../dmSync", () => ({ dmSync: { renew: syncs.dms } }));
vi.mock("../../i18n", () => ({ default: { t: (key: string) => key } }));

import { useStickerStore } from "../stickerStore";
import { linkRanOut, onLinksRenewed, stickerPutBack } from "./fileLinks";

const load = vi.fn();
const thread = vi.fn();
let release: () => void;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-30T12:00:00Z") });
  vi.clearAllMocks();
  useStickerStore.setState({ load });
  release = onLinksRenewed(thread);
});
afterEach(() => { release(); vi.useRealTimers(); vi.restoreAllMocks(); });
const link = (minutes: number) => `/api/files/stickers/ab/x.webp?exp=${Date.now() / 1000 + minutes * 60}&sig=s`;

it("should ask for new links once for all that ran out together, and again after a while", () => {
  linkRanOut(link(1));
  linkRanOut("/f/without-one");
  expect(syncs.channels).not.toHaveBeenCalled();
  for (let i = 0; i < 50; i++) linkRanOut(link(-1));
  for (const renew of [syncs.channels, syncs.dms, thread]) {
    expect(renew).toHaveBeenCalledTimes(1);
    expect(renew.mock.calls[0][0]({})).toBe(true);
    expect(renew.mock.calls[0][1]).toBe(0);
  }
  expect(load).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5 * 60_000);
  linkRanOut(link(-1));
  expect(syncs.channels).toHaveBeenCalledTimes(2);
});

it("should read again, at a time of its own, only what has the sticker that was put back", () => {
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  useStickerStore.setState({ removedIds: new Set(["x", "y"]) });
  stickerPutBack("x");
  expect([...useStickerStore.getState().removedIds]).toEqual(["y"]);
  for (const renew of [syncs.channels, syncs.dms, thread]) {
    const [concerns, wait] = renew.mock.calls[0];
    expect(wait).toBe(1500);
    expect([{ sticker: { id: "x" } }, { sticker: { id: "y" } }, { sticker: null }, {}].map(concerns)).toEqual([true, false, false, false]);
  }
});
