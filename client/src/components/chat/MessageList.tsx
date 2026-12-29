/** MessageList — Scrollable message container with auto-scroll, infinite scroll, and compact mode. */

import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile, useIsTouch } from "../../hooks/useMediaQuery";
import { getCapacitorPlatform, isElectron } from "../../utils/constants";
import { isUnseenMention } from "../../utils/unseenMention";
import MediaGallery from "../viewers/MediaGallery";
import { useChatContext, type ChatMessage } from "../../hooks/useChatContext";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import { liveMessages } from "../../stores/shared/liveMessages";
import { expandHistory, fullHistory, initialHistory, readingAnchor, restoredViewport, scrollPositions } from "./desktopHistory";
import { usePhoneReading } from "./usePhoneReading";
import { animateBubbleSend } from "./bubbleSendMotion";
import { useReadStateStore } from "../../stores/readStateStore";
import { useOutboxStore, type PendingMessage } from "../../stores/outboxStore";
import { MessageSkeleton } from "../shared/Skeleton";
import LoadingIndicator from "../shared/LoadingIndicator";
import Message, { type MessageActions } from "./Message";
import HistoryFailure from "./HistoryFailure";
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

const NO_PENDING: PendingMessage[] = [];

const historyStyle = { display: "flex", flexDirection: "column", justifyContent: "flex-end", padding: "8px 0" } as const;
// Keep Android keyboard updates on the viewport and composer. Override the
// inherited inset and its derived values directly on the history, not each row.
const androidHistoryStyle = {
  ...historyStyle,
  "--keyboard-inset": "0px",
  "--keyboard-bottom": "0px",
  "--safe-bottom-unless-keyboard": "0px",
};

/**
 * One key for a send from pending to stored. Keyed by id, confirming a send deleted its pending row
 * and inserted the stored one: for a moment the list was a row shorter, Safari (no scroll
 * anchoring) clamped the scroll position to that and kept it, so the newest message ended one row
 * below the visible area and the list stopped following. Same key: React updates the row in place.
 */
const rowKey = (msg: ChatMessage) => (msg.client_nonce ? `send-${msg.client_nonce}` : msg.id);

// Messages are immutable snapshots. A replacement gets a fresh timestamp even
// when it has the same id (e.g. a server correction after a local send).
function createDateLookup() {
  const dates = new WeakMap<ChatMessage, { day: string; time: number }>();
  return (message: ChatMessage) => {
    let stamp = dates.get(message);
    if (!stamp) {
      const date = new Date(message.created_at);
      stamp = { day: date.toDateString(), time: date.getTime() };
      dates.set(message, stamp);
    }
    return stamp;
  };
}

/** A pending send drawn as the message it will become, authored by the current user. */
function pendingAsMessage(pending: PendingMessage, author: ChatMessage["author"]): ChatMessage {
  return {
    id: `pending-${pending.nonce}`,
    client_nonce: pending.nonce,
    user_id: author.id,
    content: pending.content,
    sticker: pending.sticker,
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
    canManageMessages, showRoleColors, members, participants,
  } = useChatContext();
  return useMemo<MessageActions>(() => ({
    mode, serverId, supportsRepliesAndReactions, editMessage,
    deleteMessage, toggleReaction, setReplyingTo, setScrollToMessageId,
    pinMessage, unpinMessage, isMessagePinned, canSend,
    canManageMessages, showRoleColors, members, participants,
  }), [
    mode, serverId, supportsRepliesAndReactions, editMessage,
    deleteMessage, toggleReaction, setReplyingTo, setScrollToMessageId,
    pinMessage, unpinMessage, isMessagePinned, canSend,
    canManageMessages, showRoleColors, members, participants,
  ]);
}

// The first message may lose its date heading or join a group on prepend.
// Anchor the message itself, not its wrapper or the total height of the list.
function pagePosition(stack: HTMLElement, top: number) {
  let row = stack.firstElementChild;
  while (row instanceof HTMLElement && row.nextElementSibling && row.offsetTop + row.offsetHeight <= top) {
    row = row.nextElementSibling;
  }
  if (!(row instanceof HTMLElement)) return null;
  const message = row.id && row.lastElementChild;
  const held = message instanceof HTMLElement && message.offsetParent ? message : row;
  return { row: held, offset: held.offsetTop - top };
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
    loadFailed,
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
  // Group search and replies can point outside the loaded pages on every platform.
  const pagedReading = phone || mode === "group";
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
  const dateOf = useMemo(() => createDateLookup(), []);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(i18n?.language, {
    day: "numeric", month: "long", year: "numeric",
  }), [i18n?.language]);
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);

  // Blocked authors' messages collapse into one row; "show" reveals them for this visit only.
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const isHidden = useCallback(
    (msg: ChatMessage) => blockedUserIds.includes(msg.user_id) && !revealedIds.has(msg.id),
    [blockedUserIds, revealedIds],
  );

  if (!pagedReading && scrollToMessageId && blockedUserIds.length && !revealedIds.has(scrollToMessageId)) {
    const target = messages.find((m) => m.id === scrollToMessageId);
    if (target && isHidden(target)) setRevealedIds(new Set([...revealedIds, target.id]));
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tail = rows.at(-1);
  const desktopHistory = electron && mode !== "voice";
  const bottomKey = desktopHistory && tail ? rowKey(tail) : undefined;

  const [range, setRange] = useState(() => bottomKey && !scrollToMessageId
    ? initialHistory(messages, scrollPositions.get(visit), bottomKey, isHidden)
    : fullHistory);
  const { start: deferred, end } = range;
  const staging = deferred > 0 || end !== undefined;
  // A navigation target or a page replacement must be addressable immediately.
  if (staging && (scrollToMessageId || messages.length <= deferred || isLoadingMore)) {
    setRange(fullHistory);
  } else if (end !== undefined && (end >= messages.length || pending.some((p) => p.status === "sending"))) {
    setRange({ start: deferred });
  }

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

  const firstId = messages[0]?.id;
  const historyAnchor = useRef<{ firstId: string; row: HTMLElement; offset: number } | null>(null);
  const loadOlder = useCallback(async () => {
    const list = scrollRef.current;
    const stack = contentRef.current;
    const position = list && stack && pagePosition(stack, list.scrollTop);
    const anchor = position && firstId ? { ...position, firstId } : null;
    historyAnchor.current = anchor;
    try {
      const result = await fetchOlderMessages();
      if (result !== "loaded" && historyAnchor.current === anchor) historyAnchor.current = null;
      return result;
    } catch {
      if (historyAnchor.current === anchor) historyAnchor.current = null;
      return "failed" as const;
    }
  }, [fetchOlderMessages, firstId]);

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
    if (!staging) return;
    const frame = requestAnimationFrame(() => {
      // offsetTop rounds to pixels. Switching anchors each batch accumulates
      // rounding errors as we fill both sides of a restored viewport.
      const held = batchAnchor.current?.row;
      const row = held?.isConnected ? held : contentRef.current?.lastElementChild;
      if (row instanceof HTMLElement) batchAnchor.current = { row, offset: row.offsetTop };
      setRange((current) => expandHistory(current, messages.length));
    });
    return () => cancelAnimationFrame(frame);
  }, [range, staging, messages.length]);
  const { measure, incoming, controls, navigating } = usePhoneReading({
    enabled: pagedReading, list: scrollRef, sticky: stickToBottomRef, previousTop: prevScrollTopRef, loadOlder,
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
      if (own && (mode === "voice" || mode === "group" || pendingByMessageId.has(msg.id)) && contentRef.current) {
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
        const { top, row } = restoredViewport(list, savedPos);
        list.scrollTop = top;
        if (staging && row) batchAnchor.current = { row, offset: row.offsetTop };
        const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
        stickToBottomRef.current = end === undefined && scrollHeight - scrollTop - clientHeight < 20;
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
    if (!staging) batchAnchor.current = null;
    const list = scrollRef.current;
    if (!anchor || !list || scrollToMessageId) return;
    if (followHistory(list)) scrollToBottom();
    else if (list.contains(anchor.row)) {
      list.scrollTop += anchor.row.offsetTop - anchor.offset;
    }
    prevScrollTopRef.current = list.scrollTop;
  }, [range, staging, scrollToMessageId, followHistory]);

  // Restore on the DOM commit, not HTTP completion. An absolute target also
  // works when the browser has already applied its own scroll anchoring.
  useLayoutEffect(() => {
    const anchor = historyAnchor.current;
    const list = scrollRef.current;
    if (!anchor || !list) return;
    if (stickToBottomRef.current || scrollToMessageId || !list.contains(anchor.row)) {
      historyAnchor.current = null;
      return;
    }
    if (firstId === anchor.firstId) {
      if (!isLoadingMore) historyAnchor.current = null;
      return;
    }
    historyAnchor.current = null;
    list.scrollTop = anchor.row.offsetTop - anchor.offset;
    prevScrollTopRef.current = list.scrollTop;
  }, [firstId, isLoadingMore, scrollToMessageId, rows]);

  const clearHighlight = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => clearHighlight.current?.(), []);
  useEffect(() => {
    if (pagedReading || !scrollToMessageId) return;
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
  }, [pagedReading, scrollToMessageId, setScrollToMessageId, messages, isHidden]);

  // A restored viewport can reach the real top while we are still filling
  // rows below it. Appending those rows won't fire another scroll event.
  const deferredPaging = useRef(false);
  const checkPaging = useCallback((list: HTMLElement) => {
    const eligible = !navigating && !scrollToMessageId && list.scrollTop < 100 && hasMore && !isLoadingMore && !!channelId;
    deferredPaging.current = staging && eligible;
    if (!eligible || staging) return;
    void loadOlder().then((result) => {
      if (result === "failed" && scrollRef.current === list) {
        useToastStore.getState().addToast("error", t(mode === "voice" ? "voiceChatFailed" : "historyLoadFailed"));
      }
    });
  }, [navigating, scrollToMessageId, hasMore, isLoadingMore, channelId, staging, loadOlder, t, mode]);
  useLayoutEffect(() => {
    if (staging || !deferredPaging.current) return;
    deferredPaging.current = false;
    const list = scrollRef.current;
    if (list && !stickToBottomRef.current) checkPaging(list);
  }, [staging, checkPaging]);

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
    if (end === undefined && scrollHeight - scrollTop - clientHeight < 20) {
      stickToBottomRef.current = true;
    }
    prevScrollTopRef.current = scrollTop;

    if (channelId) {
      const stack = contentRef.current;
      const anchor = desktopHistory && stack && !stickToBottomRef.current
        ? readingAnchor(stack, scrollTop) : undefined;
      const tailRow = staging && end === undefined && stack?.lastElementChild;
      scrollPositions.set(visit, {
        top: scrollTop,
        bottomKey: stickToBottomRef.current ? bottomKey : undefined,
        anchor: anchor ?? (tailRow instanceof HTMLElement && tailRow.id
          ? { id: tailRow.id, offset: tailRow.offsetTop - scrollTop } : undefined),
        distanceFromEnd: staging && end === undefined ? scrollHeight - clientHeight - scrollTop : undefined,
      });
    }

    const anchor = historyAnchor.current;
    if (anchor && isLoadingMore && anchor.firstId === firstId) {
      // The reader can keep scrolling while the page is in flight.
      anchor.offset = anchor.row.offsetTop - scrollTop;
    }
    if (phone) measure(scrollRef.current);
    checkPaging(scrollRef.current);
  }, [phone, isLoadingMore, firstId, channelId, visit, measure, checkPaging, staging, bottomKey, desktopHistory, end]);

  // Keep the JSX for unchanged rows, including the wrapper above memo(Message).
  // Shared inputs replace the whole cache. Group boundaries, headings and menu
  // state can change independently of a message, so check them on each lookup.
  const renderRow = useMemo(() => {
    type Entry = {
      compact: boolean;
      joined: boolean;
      heading?: string;
      actionsOpen: boolean;
      pending?: PendingMessage;
      node: ReactNode;
    };
    const cache = new WeakMap<ChatMessage, Entry>();
    return (msg: ChatMessage, compact: boolean, joined: boolean, heading: string | undefined,
      actionsOpen: boolean, pending: PendingMessage | undefined) => {
      const held = cache.get(msg);
      if (held && held.compact === compact && held.joined === joined && held.heading === heading &&
        held.actionsOpen === actionsOpen && held.pending === pending) return held.node;

      const own = msg.user_id === currentUser?.id;
      const node = (
        <div key={rowKey(msg)} id={`msg-${msg.id}`} data-side={bubbles ? (own ? "out" : "in") : undefined}
          data-joined={joined ? "" : undefined}>
          {heading && (
            <div className="bubble-date">
              <time dateTime={msg.created_at}>{heading}</time>
            </div>
          )}
          {msg.message_type === "group-event" ? (
            <div className="group-event">{msg.content}</div>
          ) : msg.message_type === "call" && msg.call_meta ? (
            <CallLogRow meta={msg.call_meta} createdAt={msg.created_at} />
          ) : (
            <Message actions={actions} directory={directory} message={msg} isCompact={compact}
              isMobile={mobile} isTouch={touch} actionsOpen={actionsOpen} selectActions={selectActions} pending={pending}
              bubbleClock={bubbles && Number.isFinite(dateOf(msg).time) ? clock : undefined} />
          )}
        </div>
      );
      cache.set(msg, { compact, joined, heading, actionsOpen, pending, node });
      return node;
    };
  }, [actions, directory, currentUser?.id, bubbles, mobile, touch, dateOf, clock]);

  // Showing the paging indicator alone must not reconcile every held row.
  const messageNodes = useMemo(() => {
    /** Compact mode for consecutive messages from same author within 5min. Replies always show full header. */
    function isCompact(index: number): boolean {
      if (index === 0 || index >= rows.length) return false;

      const current = rows[index];
      if (current.reply_to_id) return false;

      const previous = rows[index - 1];
      // A collapsed blocked message cannot lend its header to the next one.
      if (isHidden(previous) || current.message_type === "group-event" || previous.message_type === "group-event") return false;

      if (current.user_id !== previous.user_id) return false;
      if (bubbles && (isHidden(current) || previous.reply_to_id ||
        current.message_type === "call" || previous.message_type === "call" ||
        dateOf(current).day !== dateOf(previous).day)) return false;

      const timeDiff = dateOf(current).time - dateOf(previous).time;

      return (!bubbles || timeDiff >= 0) && timeDiff < COMPACT_THRESHOLD;
    }

    // Consecutive blocked messages share a single reveal action.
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
    const visibleRows = staging ? rows.slice(deferred, end) : rows;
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
      const stamp = bubbles ? dateOf(msg) : undefined;
      let heading: string | undefined;
      if (stamp && stamp.day !== previousDay && Number.isFinite(stamp.time)) {
        heading = stamp.day === todayKey ? t("today") : stamp.day === yesterdayKey ? t("yesterday")
          : dateFormat.format(stamp.time);
      }
      previousDay = stamp?.day ?? "";
      nodes.push(renderRow(msg, compact[index], bubbles && !!compact[index + 1], heading,
        actionId === msg.id, pendingByMessageId.get(msg.id)));
    });
    flushRun();
    return nodes;
  }, [rows, staging, deferred, end, bubbles, isHidden, dateOf, dateFormat, t, renderRow, actionId, pendingByMessageId]);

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
  const failure = loadFailed && fetchMessages && (
    <HistoryFailure hasRows={rows.length > 0} onRetry={() => void fetchMessages()} />
  );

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
        {rows.length === 0 && failure ? failure : rows.length === 0 ? (
          <div className="msg-welcome">
            <div className="msg-welcome-icon">
              <span>{welcomeIcon}</span>
            </div>
            <h2>
              {mode === "group" ? channelName : mode === "dm"
                ? t("welcomeDM", { user: channelName })
                : mode === "voice"
                  ? t("welcomeVoice", { channel: channelName })
                  : t("welcomeChannel", { channel: channelName })}
            </h2>
            <p>
              {mode === "group" ? t("dm:groupNotice") : mode === "dm"
                ? t("dmStart", { user: channelName })
                : mode === "voice"
                  ? t("voiceStart")
                  : t("channelStart", { channel: channelName })}
            </p>
          </div>
        ) : (
          <div ref={contentRef} className={bubbles ? "bubble-stack" : undefined}
            style={phone && getCapacitorPlatform() === "android" ? androidHistoryStyle : historyStyle}>
            {messageNodes}
          </div>
        )}
      </div>

      {rows.length > 0 && failure}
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
