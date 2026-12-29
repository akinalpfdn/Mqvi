/** What the socket tells this device about the user's stickers. */
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import { handleSystemEvent } from "./systemEventHandlers";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useStickerStore } from "../../stores/stickerStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const receive = (op: string, d?: unknown) =>
  handleSystemEvent({ op, d } as WSMessage, { sendVoiceJoin: vi.fn() } as WSHandlerContext, () => {});
const ready = (over: object) => receive("ready", { session_id: "s", online_user_ids: [], servers: [], ...over });

beforeEach(() => {
  // Everything else `ready` refreshes goes to the network; not under test here.
  useP2PCallStore.setState({ setSessionId: vi.fn(), resumeCallAfterReconnect: vi.fn() });
  useMemberStore.setState({ handleReady: vi.fn() });
  useMessageStore.setState({ retryFailedSends: vi.fn() });
  useDMStore.setState({ retryFailedSends: vi.fn(), fetchChannels: vi.fn(), fetchDMSettings: vi.fn() });
  useReadStateStore.setState({ fetchAllUnreadCounts: vi.fn() });
  useFriendStore.setState({ fetchFriends: vi.fn(), fetchRequests: vi.fn() });
  useBlockStore.setState({ fetchBlocked: vi.fn() });
  useAuthStore.setState({ isSessionConfirmed: true });
});

it("should offer stickers only while the connected server says it has them", async () => {
  await ready({ stickers: true });
  expect(useStickerStore.getState().available).toBe(true);
  await ready({});
  expect(useStickerStore.getState().available).toBe(false);
});

it("should have the packs read again when another device changed them", async () => {
  const changed = vi.fn();
  useStickerStore.setState({ changed });
  expect(await receive("stickers_changed")).toBe(true);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("should hide a sticker an admin took down, until it is put back", async () => {
  await receive("sticker_removed", { sticker_id: "x" });
  await receive("sticker_removed", { sticker_id: "y" });
  expect([...useStickerStore.getState().removedIds]).toEqual(["x", "y"]);
  expect(await receive("sticker_restored", { sticker_id: "x" })).toBe(true);
  expect([...useStickerStore.getState().removedIds]).toEqual(["y"]);
});

it("should count how often the socket came up, for what failed to load meanwhile", async () => {
  const before = useStickerStore.getState().connections;
  await ready({ stickers: true });
  expect(useStickerStore.getState().connections).toBe(before + 1);
});
