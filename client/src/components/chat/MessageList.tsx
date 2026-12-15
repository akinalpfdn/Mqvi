/** MessageList — Scrollable message container with auto-scroll, infinite scroll, and compact mode. */

import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile, useIsTouch } from "../../hooks/useMediaQuery";
import { isElectron } from "../../utils/constants";
import { isUnseenMention } from "../../utils/unseenMention";
import MediaGallery from "../viewers/MediaGallery";
import { useChatContext, type ChatMessage } from "../../hooks/useChatContext";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { useUIStore } from "../../stores/uiStore";
import { liveMessages } from "../../stores/shared/liveMessages";
import { usePhoneReading } from "./usePhoneReading";
import { animateBubbleSend } from "./bubbleSendMotion";
import { useReadStateStore } from "../../stores/readStateStore";
import { useOutboxStore, type PendingMessage } from "../../stores/outboxStore";
import { MessageSkeleton } from "../shared/Skeleton";
import LoadingIndicator from "../shared/LoadingIndicator";
import Message, { type MessageActions } from "./Message";
import { useMessageDirectory } from "./useMessageDirectory";
import CallLogRow from "./CallLogRow";
import BlockedMessagesRow from "./BlockedMessagesRow";
import { useChatLayoutStore } from "../../hooks/useNarrowChat";
import "./PhoneChat.css";

/** Below this column width the message layout switches to the compact (mobile-style) mode.
 *  Kept in sync with the `@container (max-width:600px)` rule in globals.css. */
const NARROW_COLUMN_WIDTH = 600;

/** Compact threshold for consecutive messages from same author (ms) */
const COMPACT_THRESHOLD = 5 * 60 * 1000;

/** Per-channel scroll position cache. Survives component unmount/remount. */
type ScrollPosition = {
  top: number;
  bottomKey?: string;
  partial?: { distanceFromEnd: number; anchor?: { id: string; offset: number } };
};
const scrollPositions = new Map<string, ScrollPosition>();
const HISTORY_BATCH = 16;

function restoredTop(list: HTMLElement, saved: ScrollPosition) {
  if (!saved.partial) return saved.top;
  const { anchor, distanceFromEnd } = saved.partial;
  const row = anchor && document.getElementById(anchor.id);
  if (anchor && row && list.contains(row)) return row.offsetTop - anchor.offset;
  return list.scrollHeight - list.clientHeight - distanceFromEnd;
}

const NO_PENDING: PendingMessage[] = [];

/** A pending send drawn as the message it will become, authored by the current user. */
/**
 * One key for a send from pending to stored. Keyed by id, confirming a send deleted its pending row
 * and inserted the stored one: for a moment the list was a row shorter, Safari (no scroll
 * anchoring) clamped the scroll position to that and kept it, so the newest message ended one row
 * below the visible area and the list stopped following. Same key: React updates the row in place.
 */
const rowKey = (msg: ChatMessage) => (msg.client_nonce ? `send-${msg.client_nonce}` : msg.id);

function pendingAsMessage(pending: PendingMessage, author: ChatMessage["author"]): ChatMessage {
  return {
    id: `pending-${pending.nonce}`,
    client_nonce: pending.nonce,
    user_id: author.id,
    content: pending.content,
    edited_at: null,
    created_at: pending.createdAt,
    reply_to_id: pending.replyToId,
    is_pinned: false,
    author,
    attachments: pending.attachments.map((att, i) => ({ id: `${pending.nonce}-${i}`, ...att })),
    reactions: [],
    referenced_message: pending.referencedMessage,
    // Local files are shown as they are, never decrypted.
    encryption_version: 0,
  };
}

function MessageList() {
  const { mode, channelId, serverId, messages, setScrollToMessageId } = useChatContext();
  // Scroll anchors, reveal choices and animation history belong to one conversation visit.
  const owner = useAuthStore((s) => s.user?.id);
  const visit = JSON.stringify([owner, mode, channelId]);
  return <MediaGallery key={visit} messages={messages} mode={mode} channelId={channelId}
    serverId={serverId} onJump={setScrollToMessageId}>
    <ConversationRows visit={visit} />
  </MediaGallery>;
}

// Subscribe once. Row actions have no dependency on message, loading or reply state.
function useMessageActions() {
  const {
    mode, serverId, supportsRepliesAndReactions, editMessage,
    deleteMessage, toggleReaction, setReplyingTo, setScrollToMessageId,
    pinMessage, unpinMessage, isMessagePinned, canSend,
    canManageMessages, showRoleColors, members,
  } = useChatContext();
  return useMemo<MessageActions>(() => ({
    mode, serverId, supportsRepliesAndReactions, editMessage,
    deleteMessage, toggleReaction, setReplyingTo, setScrollToMessageId,
    pinMessage, unpinMessage, isMessagePinned, canSend,
    canManageMessages, showRoleColors, members,
  }), [
    mode, serverId, supportsRepliesAndReactions, editMessage,
    deleteMessage, toggleReaction, setReplyingTo, setScrollToMessageId,
    pinMessage, unpinMessage, isMessagePinned, canSend,
    canManageMessages, showRoleColors, members,
  ]);
}

function ConversationRows({ visit }: { visit: string }) {
  const { t, i18n } = useTranslation("chat");
  const {
    mode,
    channelId,
    channelName,
    serverId,
    members,
    messages,
    isLoading,
    isLoadingMore,
    hasMore,
    fetchMessages,
    fetchOlderMessages,
    scrollToMessageId,
    setScrollToMessageId,
  } = useChatContext();

  const currentUser = useAuthStore((s) => s.user);
  // The desktop renderer shares bubble presentation, but keeps its own reading and navigation.
  const electron = isElectron();
  const phone = useUIStore((s) => s.singleConversation) && !electron;
  const bubbles = phone || electron;
  const actions = useMessageActions();
  const directory = useMessageDirectory(members, serverId);
  const mobile = useIsMobile() && !electron;
  const touch = useIsTouch();
  const [actionId, selectActions] = useState<string | null>(null);
  if (actionId && (!mobile || !messages.some((m) => m.id === actionId))) selectActions(null);
  const clock = useMemo(() => new Intl.DateTimeFormat(i18n?.language, {
    hour: "2-digit", minute: "2-digit",
  }), [i18n?.language]);
  const queued = useOutboxStore((s) => mode === "voice" ? undefined : s.pendingByConversation[channelId]) ?? NO_PENDING;
  // A pending send whose stored copy is already here is drawn once, as the stored message: both
  // would share one row key (rowKey), and React would mix the two rows up.
  const pending = useMemo(() => {
    if (queued.length === 0) return queued;
    const stored = new Set(messages.map((m) => m.client_nonce).filter(Boolean));
    return stored.size === 0 ? queued : queued.filter((p) => !stored.has(p.nonce));
  }, [queued, messages]);

  // Unconfirmed sends go under every stored message: the server decides where they land once it
  // has them, and until then they are the newest thing in the conversation.
  const pendingByMessageId = useMemo(() => {
    const byId = new Map<string, PendingMessage>();
    for (const p of pending) byId.set(`pending-${p.nonce}`, p);
    return byId;
  }, [pending]);
  const rows = useMemo(
    () => (currentUser && pending.length > 0
      ? [...messages, ...pending.map((p) => pendingAsMessage(p, currentUser))]
      : messages),
    [messages, pending, currentUser]
  );
  const rowDates = useMemo(() => bubbles ? rows.map((message) => {
    const date = new Date(message.created_at);
    return { day: date.toDateString(), date, valid: Number.isFinite(date.getTime()) };
  }) : [], [bubbles, rows]);
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);

  // Blocked authors' messages collapse into one row; "show" reveals them for this visit only.
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const isHidden = useCallback(
    (msg: ChatMessage) => blockedUserIds.includes(msg.user_id) && !revealedIds.has(msg.id),
    [blockedUserIds, revealedIds],
  );

  if (!phone && scrollToMessageId && blockedUserIds.length && !revealedIds.has(scrollToMessageId)) {
    const target = messages.find((m) => m.id === scrollToMessageId);
    if (target && isHidden(target)) setRevealedIds(new Set([...revealedIds, target.id]));
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tail = rows.at(-1);
  const desktopHistory = electron && mode !== "voice";
  const bottomKey = desktopHistory && tail ? rowKey(tail) : undefined;

  // Only stage a cached desktop history opening at its end. Saved reading
  // positions and explicit jumps need the entire list for exact coordinates.
  const [deferred, setDeferred] = useState(() => {
    const saved = scrollPositions.get(visit);
    if (!bottomKey || scrollToMessageId || (saved && saved.bottomKey !== bottomKey)) return 0;
    // Leave headroom above the viewport, including on a tall display.
    let visible = Math.max(32, Math.ceil(window.innerHeight / 36) + 4);
    let index = messages.length;
    while (visible && index > 0) {
      if (!isHidden(messages[--index])) visible--;
    }
    return index;
  });
  if (deferred && (scrollToMessageId || messages.length <= deferred || isLoadingMore)) setDeferred(0);

  // Reflow the message layout by the column's real width (survives sidebar toggles / split-view).
  const narrowObserverRef = useRef<ResizeObserver | null>(null);
  const setViewportRef = useCallback((el: HTMLDivElement | null) => {
    narrowObserverRef.current?.disconnect();
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) useChatLayoutStore.getState().setIsNarrow(w < NARROW_COLUMN_WIDTH);
    });
    ro.observe(el);
    narrowObserverRef.current = ro;
  }, []);
  // Intent flag: "user wants to stay pinned to bottom". Only the user scrolling
  // UP invalidates it; programmatic scrollTo / image-load resize do not.
  const stickToBottomRef = useRef(true);
  const prevScrollTopRef = useRef(0);
  const prevMessageCountRef = useRef(0);

  const historyAnchor = useRef<{ row: HTMLElement; offset: number } | null>(null);
  const loadOlder = useCallback(() => {
    const row = contentRef.current?.firstElementChild;
    if (row instanceof HTMLElement) historyAnchor.current = { row, offset: row.offsetTop };
    return fetchOlderMessages();
  }, [fetchOlderMessages]);

  const staging = deferred > 0;
  const batchAnchor = useRef<{ row: HTMLElement; offset: number } | null>(null);
  // A scroll can precede its event, even between a commit and ResizeObserver.
  const followHistory = useCallback((list: HTMLElement) => {
    if (list.scrollTop < prevScrollTopRef.current - 5 && list.scrollHeight - list.clientHeight - list.scrollTop >= 20) {
      stickToBottomRef.current = false;
    }
    return stickToBottomRef.current;
  }, []);
  useEffect(() => {
    const list = scrollRef.current;
    if (!staging || !list) return;
    // Chromium would otherwise compensate for the same prepend a second time.
    list.style.overflowAnchor = "none";
    return () => { list.style.removeProperty("overflow-anchor"); };
  }, [staging]);
  useEffect(() => {
    if (!deferred) return;
    const frame = requestAnimationFrame(() => {
      // The first row can lose its date header as earlier messages appear.
      const row = contentRef.current?.lastElementChild;
      if (row instanceof HTMLElement) batchAnchor.current = { row, offset: row.offsetTop };
      setDeferred((remaining) => Math.max(0, remaining - HISTORY_BATCH));
    });
    return () => cancelAnimationFrame(frame);
  }, [deferred]);
  const { measure, incoming, controls, navigating } = usePhoneReading({
    enabled: phone, list: scrollRef, sticky: stickToBottomRef, previousTop: prevScrollTopRef, loadOlder,
  });

  // A nonce follows the same row through retry, REST confirmation and WS echo.
  // Seed the set on mount so revisiting a chat never animates existing rows.
  const seen = useRef<Set<string> | null>(null);
  useLayoutEffect(() => {
    seen.current = null;
  }, [channelId, bubbles]);

  const stopFlight = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => { stopFlight.current?.(); }, [bubbles]);
  useLayoutEffect(() => {
    if (!bubbles) return;
    let received = 0;
    const visited = seen.current ?? new Set<string>();
    for (const msg of rows) {
      const key = rowKey(msg);
      if (visited.has(key)) continue;
      visited.add(key);
      // Restored outbox records start failed. Retrying one should not replay it either.
      if (!seen.current || (pendingByMessageId.get(msg.id)?.status !== "sending" && !liveMessages.has(msg))) continue;
      if (msg.user_id !== currentUser?.id && !isHidden(msg)) received++;
      const body = document.getElementById("msg-" + msg.id)?.querySelector<HTMLElement>(".msg-body");
      if (!body?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) continue;
      const own = msg.user_id === currentUser?.id;
      if (own && (mode === "voice" || pendingByMessageId.has(msg.id)) && contentRef.current) {
        stopFlight.current?.();
        stopFlight.current = animateBubbleSend(body, contentRef.current, () => { stopFlight.current = undefined; });
        if (stopFlight.current) continue;
      }
      body.animate([
        { opacity: 0.35, transform: `translate(${own ? 5 : -5}px, 10px) scale(.94)` },
        { opacity: 1, transform: "none" },
      ], { duration: 205, easing: "cubic-bezier(.2,.8,.25,1)" });
    }
    if (phone) incoming(received);
    seen.current = visited;
  }, [bubbles, phone, mode, channelId, rows, pendingByMessageId, currentUser?.id, isHidden, incoming]);

  function scrollToBottom() {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }

  // ─── Mention Navigation State ───
  const [seenInRoom, setSeenInRoom] = useState<Set<string>>(() => new Set());
  const lastMentionSeen = useReadStateStore((s) => s.lastMentionSeen[channelId]);
  const markMentionSeen = useReadStateStore((s) => s.markMentionSeen);

  const mentionMessageIds = useMemo(() => {
    if (!currentUser) return [];
    const myMember = members.find((m) => m.id === currentUser.id);
    const myRoleIds = myMember?.roles?.length
      ? new Set(myMember.roles.map((r) => r.id))
      : null;

    const ids: string[] = [];
    for (const msg of messages) {
      if (mode === "voice" && seenInRoom.has(msg.id)) continue;
      if (isUnseenMention(msg, currentUser.id, myRoleIds, blockedUserIds, mode === "voice" ? undefined : lastMentionSeen)) ids.push(msg.id);
    }
    return ids;
  }, [messages, currentUser, members, lastMentionSeen, blockedUserIds, mode, seenInRoom]);

  const mentionCount = mentionMessageIds.length;

  function handleMentionNavClick() {
    if (mentionCount === 0) return;
    const msgId = mentionMessageIds[0];
    const msg = messages.find((m) => m.id === msgId);

    // Voice chat never writes to the persistent channel read state.
    if (mode === "voice") setSeenInRoom((seen) => new Set(seen).add(msgId));
    else if (msg) markMentionSeen(channelId, msgId, msg.created_at);

    setScrollToMessageId(msgId);
  }

  // A layout effect, declared before the restore below, so the reset runs FIRST. As a plain
  // effect it ran after every layout effect: a conversation that opens already holding messages
  // (from memory or the device cache) was pinned to the bottom by the restore and then unpinned
  // here, and new messages stopped scrolling it until the user scrolled by hand.
  useLayoutEffect(() => {
    stickToBottomRef.current = false;
  }, [channelId]);

  useEffect(() => {
    if (channelId) fetchMessages?.();
  }, [channelId, fetchMessages]);

  // Auto-scroll on new message when intent is sticky. Sending is the user's own act, so a new
  // pending message brings the view down even when they had scrolled up.
  const prevPendingCountRef = useRef(pending.length);
  useLayoutEffect(() => {
    if (pending.length > prevPendingCountRef.current) stickToBottomRef.current = true;
    prevPendingCountRef.current = pending.length;
    if (rows.length > prevMessageCountRef.current && stickToBottomRef.current) {
      scrollToBottom();
    }
    prevMessageCountRef.current = rows.length;
  }, [rows.length, pending.length]);

  const hasRows = rows.length > 0;
  // Re-pin to bottom while async content (images, embeds, GIFs) expands the
  // container. Uses the intent flag, not a position re-measurement, so the
  // programmatic-scroll → handleScroll feedback loop can't unstick.
  useEffect(() => {
    if (!contentRef.current) return;
    const observer = new ResizeObserver(() => {
      const list = scrollRef.current;
      if (list && stickToBottomRef.current && (!desktopHistory || followHistory(list))) {
        list.scrollTop = list.scrollHeight;
      }
    });
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [isLoading, channelId, hasRows, desktopHistory, followHistory]);

  // Re-pin when the scroll viewport itself changes height — the soft keyboard opening shrinks
  // .messages-scroll (via #root's keyboard padding) without changing content size, so the
  // contentRef observer above never fires for it and the newest message would hide behind the
  // composer. Keyed on clientHeight so a plain scrollTop change can't loop back in here.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let prevHeight = scroller.clientHeight;
    const observer = new ResizeObserver(() => {
      const h = scroller.clientHeight;
      // Only re-pin when the viewport SHRINKS (keyboard opening, window narrowing) — that's when
      // the newest message would slip behind the composer. On grow, a bottom-anchored scroll stays
      // put, and re-pinning mid-resize-drag on desktop just adds jitter.
      const shrank = h < prevHeight;
      prevHeight = h;
      if (shrank && stickToBottomRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [isLoading, channelId]);

  // Read current row counts without restoring on every append.
  const restorePosition = useEffectEvent(() => {
    if (!isLoading && (messages.length > 0 || bubbles) && scrollRef.current) {
      const savedPos = scrollPositions.get(visit);
      if (savedPos && (!bottomKey || savedPos.bottomKey !== bottomKey)) {
        const list = scrollRef.current;
        list.scrollTop = restoredTop(list, savedPos);
        const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
        stickToBottomRef.current = scrollHeight - scrollTop - clientHeight < 20;
      } else {
        scrollToBottom();
        stickToBottomRef.current = true;
      }
      prevMessageCountRef.current = rows.length;
      prevScrollTopRef.current = scrollRef.current.scrollTop;
      if (phone) measure(scrollRef.current);
    }
  });
  useLayoutEffect(() => {
    restorePosition();
  }, [isLoading, channelId, bubbles]);

  useLayoutEffect(() => {
    const anchor = batchAnchor.current;
    batchAnchor.current = null;
    const list = scrollRef.current;
    if (!anchor || !list || scrollToMessageId) return;
    if (followHistory(list)) scrollToBottom();
    else if (list.contains(anchor.row)) {
      list.scrollTop += anchor.row.offsetTop - anchor.offset;
    }
    prevScrollTopRef.current = list.scrollTop;
  }, [deferred, scrollToMessageId, followHistory]);

  // Keep the first held row at its previous screen offset when prepending a page.
  // Height deltas would also count an incoming message below the reader.
  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    const scroller = scrollRef.current;
    if (!anchor || !scroller || isLoadingMore) return;
    historyAnchor.current = null;
    if (!stickToBottomRef.current && scroller.contains(anchor.row)) {
      scroller.scrollTop += anchor.row.offsetTop - anchor.offset;
      prevScrollTopRef.current = scroller.scrollTop;
    }
  }, [isLoadingMore, rows]);

  const clearHighlight = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => clearHighlight.current?.(), []);
  useEffect(() => {
    if (phone || !scrollToMessageId) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`#msg-${CSS.escape(scrollToMessageId)}`);
    if (!el) return;
    clearHighlight.current?.();
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("msg-highlight");
    const clear = () => {
      el.classList.remove("msg-highlight");
      clearHighlight.current = undefined;
    };
    const timer = setTimeout(clear, 2000);
    clearHighlight.current = () => { clearTimeout(timer); clear(); };
    setScrollToMessageId(null);
  }, [phone, scrollToMessageId, setScrollToMessageId, messages, isHidden]);

  /** Scroll handler — direction-based intent tracking + persist position + infinite scroll. */
  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return;

    const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
    const prev = prevScrollTopRef.current;

    // Only USER scroll-up unstuck intent; programmatic scrolls (scrollToBottom on resize,
    // infinite-scroll restore) move scrollTop forward, never decrease it.
    if (scrollTop < prev - 5) {
      stickToBottomRef.current = false;
    }
    if (scrollHeight - scrollTop - clientHeight < 20) {
      stickToBottomRef.current = true;
    }
    prevScrollTopRef.current = scrollTop;

    if (channelId) {
      // A partial list has no stable absolute top. Keep the last mounted row
      // in place even if newer messages arrive while this tab is hidden.
      const row = staging && contentRef.current?.lastElementChild;
      scrollPositions.set(visit, {
        top: scrollTop,
        bottomKey: stickToBottomRef.current ? bottomKey : undefined,
        partial: staging ? {
          distanceFromEnd: scrollHeight - clientHeight - scrollTop,
          anchor: row instanceof HTMLElement && row.id ? { id: row.id, offset: row.offsetTop - scrollTop } : undefined,
        } : undefined,
      });
    }

    if (phone) measure(scrollRef.current);
    if (!staging && !navigating && scrollTop < 100 && hasMore && !isLoadingMore && channelId) {
      if (phone) {
        void loadOlder();
        return;
      }
      const prevScrollHeight = scrollRef.current.scrollHeight;
      fetchOlderMessages().then(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop =
            scrollRef.current.scrollHeight - prevScrollHeight;
        }
      });
    }
  }, [phone, hasMore, isLoadingMore, channelId, fetchOlderMessages, visit, measure, loadOlder, navigating, staging, bottomKey]);

  /** Compact mode for consecutive messages from same author within 5min. Replies always show full header. */
  function isCompact(index: number): boolean {
    if (index === 0 || index >= rows.length) return false;

    const current = rows[index];
    if (current.reply_to_id) return false;

    const previous = rows[index - 1];
    // A collapsed blocked message cannot lend its header to the next one.
    if (isHidden(previous)) return false;

    if (current.user_id !== previous.user_id) return false;
    if (bubbles && (isHidden(current) || previous.reply_to_id ||
      current.message_type === "call" || previous.message_type === "call" ||
      new Date(current.created_at).toDateString() !== new Date(previous.created_at).toDateString())) return false;

    const timeDiff =
      new Date(current.created_at).getTime() -
      new Date(previous.created_at).getTime();

    return (!bubbles || timeDiff >= 0) && timeDiff < COMPACT_THRESHOLD;
  }

  /** Consecutive hidden (blocked) messages become one BlockedMessagesRow. */
  function renderMessages(): ReactNode[] {
    const nodes: ReactNode[] = [];
    let run: ChatMessage[] = [];
    const flushRun = () => {
      if (run.length === 0) return;
      const ids = run.map((m) => m.id);
      nodes.push(
        <BlockedMessagesRow
          key={`blocked-${ids[0]}`}
          count={ids.length}
          onReveal={() => setRevealedIds((prev) => new Set([...Array.from(prev), ...ids]))}
        />,
      );
      run = [];
    };
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const visibleRows = deferred ? rows.slice(deferred) : rows;
    const compact = visibleRows.map((_, index) => isCompact(deferred + index));
    const todayKey = today.toDateString();
    const yesterdayKey = yesterday.toDateString();
    let previousDay = "";
    visibleRows.forEach((msg, index) => {
      if (isHidden(msg)) {
        run.push(msg);
        return;
      }
      flushRun();
      const stamp = rowDates[deferred + index];
      const day = stamp?.day ?? "";
      const showDate = stamp?.valid && day !== previousDay;
      previousDay = day;
      const own = msg.user_id === currentUser?.id;
      nodes.push(
        <div key={rowKey(msg)} id={`msg-${msg.id}`} data-side={bubbles ? (own ? "out" : "in") : undefined}
          data-joined={bubbles && compact[index + 1] ? "" : undefined}>
          {showDate && (
            <div className="bubble-date">
              <time dateTime={msg.created_at}>
                {day === todayKey ? t("today") : day === yesterdayKey ? t("yesterday")
                  : stamp.date.toLocaleDateString(i18n.language, { day: "numeric", month: "long", year: "numeric" })}
              </time>
            </div>
          )}
          {msg.message_type === "call" && msg.call_meta ? (
            <CallLogRow meta={msg.call_meta} createdAt={msg.created_at} />
          ) : (
            <Message actions={actions} directory={directory} message={msg} isCompact={compact[index]}
              isMobile={mobile} isTouch={touch} actionsOpen={actionId === msg.id} selectActions={selectActions} pending={pendingByMessageId.get(msg.id)}
              bubbleClock={stamp?.valid ? clock : undefined} />
          )}
        </div>,
      );
    });
    flushRun();
    return nodes;
  }

  if (!channelId) {
    return <div className="no-channel">{t("noChannel")}</div>;
  }

  // Only with nothing to show: a conversation already holding messages keeps them on screen.
  if (isLoading && rows.length === 0) {
    return (
      <div className="messages-scroll">
        <MessageSkeleton count={6} />
      </div>
    );
  }

  // Welcome icon: "#" for channels, "@" for DMs, speaker for voice
  const welcomeIcon = mode === "dm" ? "@" : mode === "voice" ? "🔊" : "#";

  return (
    <div className="chat-msg-viewport" ref={setViewportRef} style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={bubbles ? `messages-scroll chat-bubbles ${electron ? "electron-bubbles" : "phone-bubbles"}` : "messages-scroll"}
        data-mode={bubbles ? mode : undefined}
      >
        {/* Loading more indicator */}
        {isLoadingMore && (
          <div className="history-spinner">
            <LoadingIndicator />
          </div>
        )}

        {/* Messages */}
        {rows.length === 0 ? (
          <div className="msg-welcome">
            <div className="msg-welcome-icon">
              <span>{welcomeIcon}</span>
            </div>
            <h2>
              {mode === "dm"
                ? t("welcomeDM", { user: channelName })
                : mode === "voice"
                  ? t("welcomeVoice", { channel: channelName })
                  : t("welcomeChannel", { channel: channelName })}
            </h2>
            <p>
              {mode === "dm"
                ? t("dmStart", { user: channelName })
                : mode === "voice"
                  ? t("voiceStart")
                  : t("channelStart", { channel: channelName })}
            </p>
          </div>
        ) : (
          <div ref={contentRef} className={bubbles ? "bubble-stack" : undefined}
            style={{ display: "flex", flexDirection: "column", justifyContent: "flex-end", padding: "8px 0" }}>
            {renderMessages()}
          </div>
        )}
      </div>

      {controls}
      {/* Mention Navigation FAB */}
      {mentionCount > 0 && (
        <button
          className="mention-nav-fab"
          onClick={handleMentionNavClick}
          title={t("jumpToMention")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
          </svg>
          <span>{mentionCount}</span>
        </button>
      )}
    </div>
  );
}

// Opening a sibling overlay must not rebuild every row in a long conversation.
export default memo(MessageList);
