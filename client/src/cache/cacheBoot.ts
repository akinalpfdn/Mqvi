/**
 * Cold start from the device cache: the shell, the cached conversations, unsent messages and the
 * open tabs go into the stores before any network response, so the app opens on what the user
 * last saw. GET /users/me and the socket then catch up; a rejected session still signs out.
 */

import { useAuthStore } from "../stores/authStore";
import { useServerStore } from "../stores/serverStore";
import { useChannelStore } from "../stores/channelStore";
import { useDMStore } from "../stores/dmStore";
import { useReadStateStore } from "../stores/readStateStore";
import { useMessageStore } from "../stores/messageStore";
import { useUIStore } from "../stores/uiStore";
import { useOutboxStore, previewAttachments } from "../stores/outboxStore";
import { CACHE_SCHEMA, indexedDBBackend, type CacheBackend, type CachedPending, type CachedShell } from "./cacheBackend";
import { sessionClaims } from "../utils/sessionClaims";
import { getAccessToken } from "../api/client";
import { cacheEnabled, cachedUserId, partitionFor, retryPendingWipe } from "./cacheSession";

// A login can replace the access token before the shell writer updates its hint.
// This local comparison can only veto a stale restore. /me still confirms the session.
function matchesCachedUser(token: string, userId: string): boolean {
  return sessionClaims(token)?.user_id === userId;
}

/**
 * Unsent messages back into the outbox. One whose stored copy the cache already holds was sent: the
 * app closed between the confirmation landing and its outbox record being deleted. The caller
 * drops those first; they would sit next to their own stored copy under the same row key.
 */
function restorePending(records: CachedPending[], ownerId: string): void {
  const outbox = useOutboxStore.getState();
  const ordered = [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const r of ordered) {
    if (r.schema !== CACHE_SCHEMA || outbox.find(r.nonce)) continue;
    outbox.add({
      nonce: r.nonce,
      ownerId,
      sendMode: r.sendMode,
      kind: r.kind,
      conversationId: r.conversationId,
      serverId: r.serverId,
      content: r.content,
      sticker: r.sticker,
      files: r.files,
      attachments: previewAttachments(r.files),
      replyToId: r.replyToId,
      referencedMessage: r.referencedMessage,
      createdAt: r.createdAt,
      // Failed until it is tried again: text goes out by itself on the next connect, under the
      // nonce it had. One that lost its files waits for the user, who has to attach them again.
      status: "failed",
      failure: r.filesLost ? "rejected" : "transient",
      filesLost: r.filesLost,
    });
  }
}

function hydrateShell(shell: CachedShell): void {
  const saved = useServerStore.getState().activeServerId;
  const activeServerId = shell.servers.some((server) => server.id === saved) ? saved : null;
  useServerStore.setState({ servers: shell.servers, activeServerId, activeServer: null });
  useChannelStore.setState({
    categoriesByServer: shell.categoriesByServer,
    categories: (activeServerId && shell.categoriesByServer[activeServerId]) || [],
  });
  useDMStore.setState({
    policyPending: true, channels: shell.dmChannels, dmUnreadCounts: shell.dmUnreadCounts,
    deliveredMarks: shell.dmPeerMarks?.delivered ?? {}, readMarks: shell.dmPeerMarks?.read ?? {},
  });
  useReadStateStore.setState({ unreadCounts: shell.unreadCounts, channelServerMap: shell.channelServerMap });
}

/**
 * True when the app was opened from the cache — the caller then lets GET /users/me run in the
 * background instead of in front. False (nothing changed) in a browser, with no stored session,
 * or when nothing is cached for it.
 */
export async function restoreFromCache(backend: CacheBackend = indexedDBBackend): Promise<boolean> {
  const token = getAccessToken();
  if (!cacheEnabled() || !token) return false;
  try {
    // A sign-out whose wipe failed must not be undone by reading what it left.
    await retryPendingWipe(backend);
    const userId = cachedUserId();
    if (!userId || !matchesCachedUser(token, userId)) return false;

    const partition = partitionFor(userId);
    // A sign-out, a new login or a second bootstrap may win while IndexedDB is busy.
    const current = () => cachedUserId() === userId && getAccessToken() === token
      && !useAuthStore.getState().user;
    const shell = await backend.getShell(partition);
    if (!current() || !shell || shell.partition !== partition || shell.schema !== CACHE_SCHEMA || shell.user.id !== userId) return false;
    const [conversations, pending] = await Promise.all([
      backend.listConversations(partition),
      backend.listPending(partition),
    ]);

    if (!current() || conversations.some((c) => c.partition !== partition) ||
        pending.some((entry) => entry.partition !== partition)) return false;
    const storedNonces = new Set(
      conversations.flatMap((c) => (c.messages as { client_nonce?: string }[]).map((m) => m.client_nonce)).filter((n): n is string => !!n)
    );
    const sent = pending.filter((p) => storedNonces.has(p.nonce));
    await Promise.all(sent.map((p) => backend.deletePending(p.key)));

    // Every read and delete is done: from here on only synchronous store writes, all or nothing.
    // A failure above leaves the stores untouched, so a later sign-in by another account finds
    // nothing of this one in memory.
    if (!current()) return false;
    // The shell and message histories are saved independently. A leftover tree cannot
    // grant membership, and an old conversation cannot make its own tab visible.
    const servers = new Set(shell.servers.map((server) => server.id));
    const categoriesByServer = Object.fromEntries(
      Object.entries(shell.categoriesByServer).filter(([id]) => servers.has(id)),
    );
    const dmIds = new Set(shell.dmChannels.map((dm) => dm.id));
    const visible = (id: string, server?: string) =>
      !!server && categoriesByServer[server]?.some((group) => group.channels.some((ch) => ch.id === id)) === true;
    hydrateShell({ ...shell, categoriesByServer });
    for (const c of conversations) {
      if (c.schema !== CACHE_SCHEMA || (c.kind === "channel" ? !visible(c.id, c.serverId) : !dmIds.has(c.id))) continue;
      if (c.kind === "channel") useMessageStore.getState().hydrateConversation(c.id, c.messages, c.hasMore, c.position);
      else useDMStore.getState().hydrateConversation(c.id, c.messages, c.hasMore, c.position);
    }
    restorePending(pending.filter((p) => !storedNonces.has(p.nonce)), userId);
    useUIStore.getState().restoreLayout(shell.ui, (tab) => tab.type === "dm"
      ? dmIds.has(tab.channelId) : visible(tab.channelId, tab.serverInfo?.serverId));

    useAuthStore.getState().openFromCache(shell.user);
    return true;
  } catch (err) {
    // Starting the normal way is always possible; a cache that cannot be read is not a reason to fail.
    console.error("[cache] could not start from the cache:", err);
    return false;
  }
}
