/**
 * Cold start from the device cache, on the real IndexedDB backend (fake-indexeddb): the app opens on
 * the cached shell, conversations, tabs and unsent messages before any network answer; an offline
 * start stays in the app; a refused session ends on login with the cache gone.
 */
import "fake-indexeddb/auto";
import { renderHook } from "@testing-library/react";
import { useResetOnSignOut } from "../hooks/useResetOnSignOut";
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { CachedShell, CachedConversation, CachedPending } from "./cacheBackend";
import type { CategoryWithChannels, DMChannelWithUser, Message, User } from "../types";
import type { Tab } from "../stores/uiStore";

vi.mock("../utils/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/constants")>()),
  isNativeApp: () => true,
  SERVER_URL: "https://chat.example",
}));
vi.mock("../i18n", () => ({
  default: { language: "en", t: (k: string) => k },
  changeLanguage: vi.fn(),
  resolveLanguage: () => "en",
  SUPPORTED_LANGUAGES: { en: true, tr: true },
}));
const authApi = vi.hoisted(() => ({ getMe: vi.fn() }));
vi.mock("../api/auth", () => authApi);
const messageApi = vi.hoisted(() => ({ getMessages: vi.fn() }));
vi.mock("../api/messages", () => messageApi);
vi.mock("../api/readState", () => ({ markRead: vi.fn(async () => ({ success: true })) }));
vi.mock("../crypto/channelEncryption", () => ({ decryptChannelMessages: vi.fn(async (m: unknown[]) => m) }));

const { setTokens, clearTokens } = await import("../api/client");
const { restoreFromCache } = await import("./cacheBoot");
const { indexedDBBackend: backend, CACHE_SCHEMA } = await import("./cacheBackend");
const { rememberCachedUser, partitionFor } = await import("./cacheSession");
const { startConversationCache } = await import("./conversationCache");
const { useAuthStore } = await import("../stores/authStore");
const { useMessageStore } = await import("../stores/messageStore");
const { useOutboxStore, resetOutbox } = await import("../stores/outboxStore");
const { useUIStore } = await import("../stores/uiStore");
const { useServerStore } = await import("../stores/serverStore");
const { usePreferencesStore } = await import("../stores/preferencesStore");

const yes = () => true;
const alice = { id: "alice", username: "alice" } as User;
const partition = "https://chat.example|alice";
const at = (i: number) => new Date(Date.UTC(2026, 9, 21, 10, 0, i)).toISOString();
const msg = (id: string, i: number) => ({ id, channel_id: "c1", content: id, created_at: at(i) }) as Message;

const tab = (id: string, type: Tab["type"], channelId: string, serverId?: string): Tab => ({
  id, type, channelId, label: channelId, ...(serverId ? { serverInfo: { serverId, serverName: "S", serverIconUrl: null } } : {}),
});

function shell(): CachedShell {
  return {
    partition, schema: CACHE_SCHEMA, user: alice,
    servers: [{ id: "s1" }] as never,
    categoriesByServer: { s1: [{ channels: [{ id: "c1" }] }] as unknown as CategoryWithChannels[] },
    dmChannels: [{ id: "d1" }] as DMChannelWithUser[],
    unreadCounts: { c1: 2 }, channelServerMap: { c1: "s1" }, dmUnreadCounts: {},
    ui: {
      panels: {
        "panel-7": {
          id: "panel-7",
          // c9 is no longer visible; the voice tab never comes back.
          tabs: [tab("tab-1", "text", "c1", "s1"), tab("tab-2", "text", "c9", "s1"), tab("tab-3", "voice", "v1", "s1")],
          activeTabId: "tab-1",
        },
      },
      layout: { type: "leaf", panelId: "panel-7" },
      activePanelId: "panel-7",
    },
  };
}

const conversation: CachedConversation = {
  key: `${partition}|channel:c1`, partition, kind: "channel", id: "c1", serverId: "s1",
  messages: [msg("m1", 1), msg("m2", 2), msg("m3", 3)], hasMore: false, openedAt: 1, schema: CACHE_SCHEMA,
};
const unsent: CachedPending = {
  key: `${partition}|n1`, partition, schema: CACHE_SCHEMA, nonce: "n1", kind: "channel", conversationId: "c1",
  serverId: "s1", sendMode: "e2ee", content: "queued", replyToId: null, referencedMessage: null, createdAt: at(9), files: [], filesLost: false,
};

const tokenFor = (user_id: string) => `header.${btoa(JSON.stringify({ user_id }))}.signature`;

async function seed() {
  await backend.putShell(shell(), yes);
  await backend.putConversation(conversation, yes);
  await backend.putPending(unsent, yes);
  rememberCachedUser("alice");
  setTokens(tokenFor("alice"), "r", "f");
}

beforeEach(async () => {
  vi.clearAllMocks();
  await backend.clear(null);
  localStorage.clear();
  resetOutbox();
  useUIStore.setState(useUIStore.getInitialState());
  useMessageStore.getState().invalidateFetchCache();
  useAuthStore.setState({ user: null, isInitialized: false, isServerUnreachable: false, isSessionConfirmed: true });
  useServerStore.setState({ servers: [], activeServerId: "s1" });
  usePreferencesStore.setState({ fetchAndApply: vi.fn(async () => {}) } as never);
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});

describe("cold start from the cache", () => {
  it("should know how far the other side of a DM had got", async () => {
    const mark = { message_id: "m", created_at: at(1) };
    await seed();
    await backend.putShell({ ...shell(), dmPeerMarks: { delivered: { d1: mark }, read: { d1: mark } } }, yes);
    expect(await restoreFromCache(backend)).toBe(true);
    const { useDMStore } = await import("../stores/dmStore");
    expect(useDMStore.getState()).toMatchObject({ deliveredMarks: { d1: mark }, readMarks: { d1: mark } });
  });

  it("should open on the cached user, conversation, tabs and unsent messages", async () => {
    await seed();

    expect(await restoreFromCache()).toBe(true);

    expect(useAuthStore.getState()).toMatchObject({ user: alice, isInitialized: true, isSessionConfirmed: false });
    expect(useMessageStore.getState().messagesByChannel["c1"].map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(useServerStore.getState().servers.map((s) => s.id)).toEqual(["s1"]);
    const panels = Object.values(useUIStore.getState().panels);
    expect(panels.flatMap((p) => p.tabs.map((t) => t.channelId))).toEqual(["c1"]);
    expect(panels[0].id).not.toBe("panel-7"); // fresh ids, so the next panel opened cannot collide
    expect(useOutboxStore.getState().pendingByConversation["c1"]).toMatchObject([
      { nonce: "n1", status: "failed", failure: "transient", sendMode: "e2ee", ownerId: "alice" },
    ]);
  });

  it("should bring an unsent sticker back as that sticker", async () => {
    const sticker = { id: "st1", file_url: "/f/st1", width: 10, height: 10, animated: false };
    await seed();
    await backend.putPending({ ...unsent, sendMode: "plaintext", content: "", sticker }, yes);
    expect(await restoreFromCache()).toBe(true);
    expect(useOutboxStore.getState().pendingByConversation["c1"]).toMatchObject([{ nonce: "n1", sticker }]);
  });

  it("ignores orphaned server trees and messages while preserving pending sends and unread counts", async () => {
    await seed();
    await backend.putShell({ ...shell(), servers: [] }, yes);
    expect(await restoreFromCache()).toBe(true);
    expect(useServerStore.getState().activeServerId).toBeNull();
    expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
    expect(Object.values(useUIStore.getState().panels).flatMap((p) => p.tabs)).toEqual([]);
    expect(useOutboxStore.getState().pendingByConversation.c1[0].nonce).toBe("n1");
    const { useReadStateStore } = await import("../stores/readStateStore");
    expect(useReadStateStore.getState().unreadCounts.c1).toBe(2);
  });

  it("rejects a stale shell hint after a different login replaces the token", async () => {
    await seed();
    setTokens(tokenFor("bob"), "r", "f");
    expect(await restoreFromCache()).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useOutboxStore.getState().pendingByConversation.c1).toBeUndefined();
  });

  it("does not commit a cache read that outlives the account", async () => {
    await seed();
    const result = await restoreFromCache({
      ...backend,
      listPending: async (id) => {
        const pending = await backend.listPending(id);
        rememberCachedUser("bob");
        useAuthStore.setState({ user: { id: "bob" } as User });
        return pending;
      },
    });
    expect(result).toBe(false);
    expect(useAuthStore.getState().user?.id).toBe("bob");
    expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
    expect(useOutboxStore.getState().pendingByConversation.c1).toBeUndefined();
  });

  it("should not bring back an unsent message whose stored copy the cache already holds", async () => {
    await seed();
    // The app closed between the confirmation landing and the outbox record being deleted.
    await backend.putConversation({ ...conversation, messages: [...conversation.messages, { ...msg("m4", 4), client_nonce: "n1" }] }, yes);

    await restoreFromCache();

    expect(useOutboxStore.getState().find("n1")).toBeUndefined();
    expect(await backend.listPending(partition)).toEqual([]);
  });

  it("should start normally without a stored session", async () => {
    await seed();
    clearTokens();

    expect(await restoreFromCache()).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("should not open a cache written for another backend", async () => {
    await seed();
    localStorage.setItem("mqvi_cache_user", JSON.stringify({ server: "https://other.example", userId: "alice" }));

    expect(await restoreFromCache()).toBe(false);
  });

  it("should resync a cached conversation on first open instead of loading a page on top", async () => {
    await seed();
    await restoreFromCache();
    // m2 was deleted while the app was closed.
    messageApi.getMessages.mockResolvedValue({ success: true, data: { messages: [msg("m1", 1), msg("m3", 3)], has_more: false } });

    await useMessageStore.getState().fetchMessages("c1", "s1");

    expect(messageApi.getMessages).toHaveBeenCalledWith("s1", "c1", undefined, 50, expect.any(AbortSignal));
    expect(useMessageStore.getState().messagesByChannel["c1"].map((m) => m.id)).toEqual(["m1", "m3"]);
  });
});

describe("confirming the cached session", () => {
  beforeEach(async () => {
    await seed();
    await restoreFromCache();
  });

  it("should confirm and refresh the user when /users/me answers", async () => {
    authApi.getMe.mockResolvedValue({ success: true, data: { ...alice, display_name: "Alice" }, httpStatus: 200 });

    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState()).toMatchObject({ isSessionConfirmed: true, user: { display_name: "Alice" } });
  });

  it("clears the offline shell before exposing a different confirmed identity", async () => {
    const { unmount } = renderHook(useResetOnSignOut);
    authApi.getMe.mockResolvedValue({ success: true, data: { id: "bob" }, httpStatus: 200 });
    await useAuthStore.getState().initialize();
    expect(useAuthStore.getState().user?.id).toBe("bob");
    expect(useMessageStore.getState().messagesByChannel.c1).toBeUndefined();
    expect(useOutboxStore.getState().pendingByConversation.c1).toBeUndefined();
    expect(useServerStore.getState().servers).toEqual([]);
    unmount();
  });

  it("should stay in the app, not on the connecting screen, when the server cannot be reached", async () => {
    authApi.getMe.mockResolvedValue({ success: false, httpStatus: 0 });

    await useAuthStore.getState().initialize();

    expect(useAuthStore.getState()).toMatchObject({ user: alice, isServerUnreachable: false, isSessionConfirmed: false });
  });

  it("should leave the app but keep unsent messages and the cache when /users/me is refused without a sign-out", async () => {
    // A 403 from a proxy or a 404 mid-deploy: the tokens are still here, so this is not a sign-out.
    authApi.getMe.mockResolvedValue({ success: false, httpStatus: 403, error: "forbidden" });
    // The app is up, as it is after a cold start: its cache writer mirrors the outbox to disk, so
    // emptying the outbox while it still runs would delete the records too.
    startConversationCache("alice");
    await new Promise((r) => setTimeout(r, 20));

    await useAuthStore.getState().initialize();
    await new Promise((r) => setTimeout(r, 0));

    expect(useAuthStore.getState().user).toBeNull();
    expect(useOutboxStore.getState().find("n1")).toBeUndefined();
    // Still on disk for the next start.
    expect(await backend.listPending(partitionFor("alice"))).toHaveLength(1);
    expect(await backend.getShell(partitionFor("alice"))).toBeDefined();
  });
});
