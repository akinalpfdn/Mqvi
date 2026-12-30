/** What the socket tells this device about friends and suggestions. */
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../i18n", () => ({ default: { t: (k: string) => k } }));

import { handleSystemEvent } from "./systemEventHandlers";
import { useBlockStore } from "../../stores/blockStore";
import { useDMStore } from "../../stores/dmStore";
import { useFriendStore } from "../../stores/friendStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useReadStateStore } from "../../stores/readStateStore";
import type { WSMessage } from "../../types";
import type { WSHandlerContext } from "./types";

const receive = (op: string, d?: unknown) =>
  handleSystemEvent({ op, d } as WSMessage, { sendVoiceJoin: vi.fn() } as WSHandlerContext, () => {});
const fetchFriends = vi.fn();
const fetchRequests = vi.fn();

beforeEach(() => {
  // Everything else `ready` refreshes goes to the network; not under test here.
  useP2PCallStore.setState({ setSessionId: vi.fn(), resumeCallAfterReconnect: vi.fn() });
  useMemberStore.setState({ handleReady: vi.fn() });
  useMessageStore.setState({ retryFailedSends: vi.fn() });
  useDMStore.setState({ retryFailedSends: vi.fn(), fetchChannels: vi.fn(), fetchDMSettings: vi.fn() });
  useReadStateStore.setState({ fetchAllUnreadCounts: vi.fn() });
  useBlockStore.setState({ fetchBlocked: vi.fn() });
  fetchFriends.mockReset();
  fetchRequests.mockReset();
  useFriendStore.setState({ fetchFriends, fetchRequests });
});

it("should read friends and requests again when another of the user's devices changed them", async () => {
  expect(await receive("friends_changed")).toBe(true);
  expect(fetchFriends).toHaveBeenCalledTimes(1);
  expect(fetchRequests).toHaveBeenCalledTimes(1);
});

it("should count how often the socket came up, for suggestions on screen to be read again", async () => {
  const before = useFriendStore.getState().connections;
  await receive("ready", { session_id: "s", online_user_ids: [], servers: [] });
  expect(useFriendStore.getState().connections).toBe(before + 1);
});
