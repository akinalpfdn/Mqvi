/** Message — Renders a single message. Works in both channel and DM via ChatContext. */

import { useState, useMemo, useCallback, useRef, useContext } from "react";
import { useTranslation } from "react-i18next";
import { formatMessageTime, formatFullDateTime } from "../../utils/dateFormat";
import { mentionsToText } from "../../utils/mentions";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useChatContext, type ChatMessage } from "../../hooks/useChatContext";
import { copyToClipboard, isElectron } from "../../utils/constants";
import { useConfirm } from "../../hooks/useConfirm";
import { useContextMenu } from "../../hooks/useContextMenu";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { useIsTouch } from "../../hooks/useMediaQuery";
import { useLongPress } from "../../hooks/useLongPress";
import { useSwipeReply } from "./useSwipeReply";
import type { ContextMenuItem } from "../../hooks/useContextMenu";
import Avatar from "../shared/Avatar";
import BadgePill from "../shared/BadgePill";
import ContextMenu from "../shared/ContextMenu";
import EmojiPicker from "../shared/EmojiPicker";
import InviteCard from "./InviteCard";
import LinkPreviewCard from "./LinkPreviewCard";
import MemberCard from "../members/MemberCard";
import MentionAutocomplete from "./MentionAutocomplete";
import { OpenMedia } from "../viewers/mediaContext";
import { KLIPY_REGEX } from "./sharedItems";
import MessageAttachments from "./MessageAttachments";
import MessageHoverActions from "./MessageHoverActions";
import MessageReactions from "./MessageReactions";
import MobileMessageActions from "./MobileMessageActions";
import PendingMessageStatus from "./PendingMessageStatus";
import DeliveryMark from "./DeliveryMark";
import { deliveryState } from "../../utils/deliveryState";
import ReportModal from "../shared/ReportModal";
import { REPORT_EXCERPT_MAX } from "../../api/report";
import { useUserBadges } from "../../hooks/useUserBadges";
import { useRolesForServer } from "../../stores/roleStore";
import type { PendingMessage } from "../../stores/outboxStore";
import type { MemberWithRoles, User } from "../../types";

/** Invite pattern */
const INVITE_REGEX = /^https?:\/\/[^\s/]+\/invite\/([a-f0-9]{16})$/i;


type MessageProps = {
  message: ChatMessage;
  /** Consecutive message from same author? (compact mode) */
  isCompact: boolean;
  /** Bubble layouts put a short time beside the content. */
  bubbleTime?: string;
  /**
   * Set while the server has not confirmed this message. It has no server id yet, so every action
   * that needs one (react, reply, edit, delete, pin, report) is off and a delivery line shows.
   */
  pending?: PendingMessage;
};

/** Returns role type based on member's highest-position role. */
function getRoleType(member: MemberWithRoles | undefined): "admin" | "mod" | null {
  if (!member || member.roles.length === 0) return null;

  const highest = member.roles.reduce((h, r) =>
    r.position > h.position ? r : h
  );

  const name = highest.name.toLowerCase();
  if (name.includes("admin") || name.includes("owner")) return "admin";
  if (name.includes("mod")) return "mod";
  return null;
}

/** Returns color of member's highest-position role. */
function getHighestRoleColor(member: MemberWithRoles | undefined): string | undefined {
  if (!member || member.roles.length === 0) return undefined;

  const highest = member.roles.reduce((h, r) =>
    r.position > h.position ? r : h
  );

  return highest.color || undefined;
}

/** Size an edit textarea to its content so the whole message is visible while editing. */
function autoGrowEdit(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function Message({ message, isCompact, pending, bubbleTime }: MessageProps) {
  const { t, i18n } = useTranslation("chat");
  const currentUser = useAuthStore((s) => s.user);

  const openMedia = useContext(OpenMedia);

  // ChatContext — abstracts channel vs DM store differences
  const {
    mode,
    serverId,
    supportsRepliesAndReactions = true,
    editMessage,
    deleteMessage,
    toggleReaction,
    setReplyingTo,
    setScrollToMessageId,
    pinMessage,
    unpinMessage,
    isMessagePinned,
    canSend,
    canManageMessages,
    showRoleColors,
    members,
  } = useChatContext();

  const roles = useRolesForServer(serverId);
  const electron = isElectron();
  const isMobile = useIsMobile() && !electron;
  const isTouch = useIsTouch();
  const confirm = useConfirm();
  const { menuState, openMenu, closeMenu } = useContextMenu();
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(message.content ?? "");
  const [editMentionQuery, setEditMentionQuery] = useState<string | null>(null);
  const editMentionStartRef = useRef<number>(-1);
  const editMentionSelectionsRef = useRef<import("./MentionAutocomplete").MentionSelection[]>([]);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  // Callback ref: size the textarea to its content as soon as edit mode opens.
  const setEditTextareaRef = useCallback((el: HTMLTextAreaElement | null) => {
    editTextareaRef.current = el;
    if (el) autoGrowEdit(el);
  }, []);
  const [pickerSource, setPickerSource] = useState<"bar" | "hover" | null>(null);
  const [editEmojiOpen, setEditEmojiOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [profileTarget, setProfileTarget] = useState<{ user: User; top: number; left: number } | null>(null);

  const isOwner = currentUser?.id === message.user_id;
  // Report: other users' messages only; a deleted author has nothing left to eject.
  const canReport = !isOwner && !!message.author && !message.author.deleted_at;
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);
  const isReplyToBlocked =
    !!message.referenced_message?.author && blockedUserIds.includes(message.referenced_message.author.id);

  // Role info — skipped in DM where showRoleColors=false, members=[]
  const member = showRoleColors ? members.find((m) => m.id === message.user_id) : undefined;
  const roleType = getRoleType(member);
  const roleColor = getHighestRoleColor(member);

  const showIdentity = !bubbleTime || (!isCompact && !isOwner && (mode !== "dm" || !!message.author?.deleted_at));
  const userBadges = useUserBadges(message.user_id, showIdentity);

  const isPinned = isMessagePinned(message.id);
  const delivery = deliveryState(isOwner, mode, pending, message.delivered);

  // Check if current user is mentioned (user mention or role mention)
  const currentMember = members.find((m) => m.id === currentUser?.id);
  const isMentioned = useMemo(() => {
    if (!currentUser) return false;
    // Direct @user mention
    if (message.mentions?.includes(currentUser.id)) return true;
    // Role mention — check if current user has any of the mentioned roles
    if (message.role_mentions?.length && currentMember?.roles?.length) {
      const myRoleIds = new Set(currentMember.roles.map((r) => r.id));
      return message.role_mentions.some((rid) => myRoleIds.has(rid));
    }
    return false;
  }, [message, currentUser, currentMember]);

  /** Smart timestamp: today->time, yesterday->"Yesterday 22:15", older->date */
  const locale = i18n.language ?? "en";
  const yesterdayLabel = t("yesterday");
  const timeLabels = useMemo(() => ({ yesterday: yesterdayLabel }), [yesterdayLabel]);

  const formatTime = (dateStr: string) =>
    formatMessageTime(dateStr, locale, timeLabels);

  const formatFullDate = (dateStr: string) =>
    formatFullDateTime(dateStr, locale);

  /** Save edit on Enter */
  async function handleEditSave() {
    const tokenized = convertEditMentionTokens(editContent.trim());
    if (tokenized && tokenized !== message.content) {
      await editMessage(message.id, tokenized);
    }
    editMentionSelectionsRef.current = [];
    setIsEditing(false);
  }

  /** Cancel edit on Escape */
  function handleEditCancel() {
    setEditContent(message.content ?? "");
    setEditMentionQuery(null);
    setIsEditing(false);
  }

  /** Detect @mention while editing */
  function handleEditChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    setEditContent(value);
    autoGrowEdit(e.target);

    const cursorPos = e.target.selectionStart ?? value.length;
    const textBeforeCursor = value.slice(0, cursorPos);
    const atIndex = textBeforeCursor.lastIndexOf("@");

    if (atIndex >= 0) {
      const charBeforeAt = atIndex > 0 ? textBeforeCursor[atIndex - 1] : " ";
      if (charBeforeAt === " " || charBeforeAt === "\n" || atIndex === 0) {
        const query = textBeforeCursor.slice(atIndex + 1);
        if (!query.includes("\n")) {
          editMentionStartRef.current = atIndex;
          setEditMentionQuery(query);
        } else {
          setEditMentionQuery(null);
        }
      } else {
        setEditMentionQuery(null);
      }
    } else {
      setEditMentionQuery(null);
    }
  }

  /** Insert selected mention into edit content */
  function handleEditMentionSelect(mention: import("./MentionAutocomplete").MentionSelection) {
    const start = editMentionStartRef.current;
    if (start < 0) return;

    editMentionSelectionsRef.current.push(mention);

    const cursorPos = editTextareaRef.current?.selectionStart ?? editContent.length;
    const before = editContent.slice(0, start);
    const after = editContent.slice(cursorPos);
    const displayText = `@${mention.name}`;
    const newContent = `${before}${displayText} ${after}`;

    setEditContent(newContent);
    setEditMentionQuery(null);
    editMentionStartRef.current = -1;

    requestAnimationFrame(() => {
      if (editTextareaRef.current) {
        const pos = start + displayText.length + 1;
        editTextareaRef.current.selectionStart = pos;
        editTextareaRef.current.selectionEnd = pos;
        editTextareaRef.current.focus();
      }
    });
  }

  /** Convert @name mentions to tokens in edit content */
  function convertEditMentionTokens(text: string): string {
    let result = text;
    const sorted = [...editMentionSelectionsRef.current].sort((a, b) => b.name.length - a.name.length);
    for (const m of sorted) {
      const token = m.type === "role" ? `<@&${m.id}>` : `<@${m.id}>`;
      const escaped = m.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`@${escaped}`, "gi"), token);
    }
    return result;
  }

  /** Insert an emoji at the cursor while editing */
  function handleEditEmojiSelect(emoji: string) {
    const cursorPos = editTextareaRef.current?.selectionStart ?? editContent.length;
    setEditContent(editContent.slice(0, cursorPos) + emoji + editContent.slice(cursorPos));
    setEditEmojiOpen(false);
    requestAnimationFrame(() => {
      const el = editTextareaRef.current;
      if (!el) return;
      const pos = cursorPos + emoji.length;
      el.selectionStart = pos;
      el.selectionEnd = pos;
      el.focus();
      autoGrowEdit(el);
    });
  }

  /** Delete with confirmation dialog */
  async function handleDelete() {
    const ok = await confirm({
      message: t("deleteMessageConfirm"),
      confirmLabel: t("deleteMessage"),
      danger: true,
    });
    if (!ok) return;
    await deleteMessage(message.id);
  }

  /** Toggle pin/unpin */
  async function handlePinToggle() {
    if (isPinned) {
      await unpinMessage(message.id);
    } else {
      await pinMessage(message.id);
    }
  }

  /** Opens ReplyBar */
  function handleReply() {
    setReplyingTo(message);
  }

  /** Scroll to referenced message when reply preview is clicked */
  function handleScrollToReply() {
    if (message.reply_to_id) {
      setScrollToMessageId(message.reply_to_id);
    }
  }

  /** Toggle emoji reaction */
  function handleReaction(emoji: string) {
    toggleReaction(message.id, emoji);
  }

  /** Open the author's profile card, anchored to the clicked avatar */
  function openProfileCard(e: React.MouseEvent) {
    // A deleted account keeps its old name and avatar on the row; the card would show them.
    if (!message.author || isAuthorDeleted) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setProfileTarget({ user: message.author, top: rect.top, left: rect.right + 8 });
  }

  /** Right-click context menu */
  function handleContextMenu(e: React.MouseEvent) {
    const items: ContextMenuItem[] = [];

    if (supportsRepliesAndReactions) {
      items.push({
        label: t("replyMessage"),
        onClick: handleReply,
      });
      items.push({
        label: t("addReaction"),
        onClick: () => setPickerSource("bar"),
      });
    }

    // Copy Message — everyone
    items.push({
      label: t("copyMessage"),
      onClick: () => {
        if (message.content) copyToClipboard(message.content);
      },
    });

    if (mode !== "voice" && canManageMessages) {
      items.push({
        label: isPinned ? t("unpinMessage") : t("pinMessage"),
        onClick: handlePinToggle,
        separator: true,
      });
    }

    // Edit — owner only
    if (isOwner) {
      items.push({
        label: t("editMessage"),
        onClick: () => {
          setEditContent(message.content ?? "");
          setIsEditing(true);
        },
        separator: !canManageMessages,
      });
    }

    // Delete — owner or ManageMessages
    if (isOwner || canManageMessages) {
      items.push({
        label: t("deleteMessage"),
        onClick: handleDelete,
        danger: true,
      });
    }

    // Report — other users' messages
    if (canReport) {
      items.push({
        label: t("reportMessage"),
        onClick: () => setReportOpen(true),
        danger: true,
        separator: true,
      });
    }

    // Copy ID — everyone (debug/power user)
    items.push({
      label: t("copyId"),
      onClick: () => copyToClipboard(message.id),
      separator: true,
    });

    openMenu(e, items);
  }

  // Long-press — opens bottom sheet on mobile instead of context menu
  const longPressHandlers = useLongPress(
    useCallback(() => setMobileActionsOpen(true), []),
    { delay: 500 }
  );
  const swipeEnabled = !!bubbleTime && !electron && supportsRepliesAndReactions && canSend && !pending && !isEditing;
  const swipeHandlers = useSwipeReply(swipeEnabled, longPressHandlers, handleReply);

  // Tombstone/soft-deleted authors render as "[deleted user]" — protects privacy
  // and makes content provenance clear without breaking message history.
  const isAuthorDeleted = !!message.author?.deleted_at;
  const displayName = isAuthorDeleted
    ? t("deletedUser", { ns: "common" })
    : message.author?.display_name ?? message.author?.username ?? "Unknown";

  /** Captures token mentions <@id>/<@&id>, legacy @word mentions, and URLs */
  const TOKEN_REGEX = /(<@&?[a-z0-9]+>|@\w+|https?:\/\/[^\s<]+)/gi;

  /** Parse message content: @mentions, invite cards, Klipy GIFs, clickable links. */
  function renderContent(text: string | null): React.ReactNode {
    if (!text) return null;

    // Entire message is a single Klipy GIF URL — render as inline image
    const trimmed = text.trim();
    if (KLIPY_REGEX.test(trimmed)) {
      if (openMedia && !pending) return (
        <button className="msg-attachment-imgbtn" onClick={() => openMedia(message.id, "GIF", "image/gif")}>
          <img src={trimmed} alt="GIF" className="msg-gif-embed" loading="lazy" />
        </button>
      );
      return (
        <a href={trimmed} target="_blank" rel="noopener noreferrer">
          <img src={trimmed} alt="GIF" className="msg-gif-embed" loading="lazy" />
        </a>
      );
    }

    // Build lookup maps for token resolution
    const roleById = new Map<string, { name: string; color: string }>();
    for (const r of roles) {
      roleById.set(r.id, { name: r.name, color: r.color });
    }
    const memberById = new Map<string, { username: string; displayName: string | null }>();
    for (const m of members) {
      memberById.set(m.id, { username: m.username, displayName: m.display_name });
    }
    // Legacy: role name lookup for old @rolename format
    const roleByName = new Map<string, { color: string }>();
    for (const r of roles) {
      roleByName.set(r.name.toLowerCase(), { color: r.color });
    }

    const parts = text.split(TOKEN_REGEX);
    return parts.map((part, i) => {
      // Token mention: <@&roleId> or <@userId>
      const roleTokenMatch = part.match(/^<@&([a-z0-9]+)>$/);
      if (roleTokenMatch) {
        const role = roleById.get(roleTokenMatch[1]);
        if (role) {
          return (
            <span
              key={i}
              className="msg-role-mention"
              style={{ color: role.color, backgroundColor: `${role.color}20` }}
            >
              @{role.name}
            </span>
          );
        }
        return <span key={i} className="msg-mention">@unknown-role</span>;
      }

      const userTokenMatch = part.match(/^<@([a-z0-9]+)>$/);
      if (userTokenMatch) {
        const member = memberById.get(userTokenMatch[1]);
        if (member) {
          return (
            <span key={i} className="msg-mention">
              @{member.displayName ?? member.username}
            </span>
          );
        }
        return <span key={i} className="msg-mention">@unknown-user</span>;
      }

      // Legacy @username mention (backward compat for old messages)
      if (/^@\w+$/.test(part)) {
        const name = part.slice(1).toLowerCase();
        const roleInfo = roleByName.get(name);
        if (roleInfo) {
          return (
            <span
              key={i}
              className="msg-role-mention"
              style={{ color: roleInfo.color, backgroundColor: `${roleInfo.color}20` }}
            >
              {part}
            </span>
          );
        }
        const mentionedMember = members.find((m) => m.username.toLowerCase() === name);
        if (mentionedMember) {
          return (
            <span key={i} className="msg-mention">
              @{mentionedMember.display_name ?? mentionedMember.username}
            </span>
          );
        }
        return part;
      }

      // Invite link → InviteCard
      const inviteMatch = part.match(INVITE_REGEX);
      if (inviteMatch) {
        return <InviteCard key={i} code={inviteMatch[1]} />;
      }
      // Generic URL — clickable link
      if (/^https?:\/\//i.test(part)) {
        return (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="msg-link">
            {part}
          </a>
        );
      }
      return part;
    });
  }

  /** URLs to show link previews for. Excludes invite/Klipy URLs. Max 5. */
  const previewUrls = useMemo(() => {
    if (!message.content) return [];
    const matches = message.content.match(/https?:\/\/[^\s<]+/gi);
    if (!matches) return [];

    const unique = [...new Set(matches)];
    return unique
      .filter((u) => !INVITE_REGEX.test(u) && !KLIPY_REGEX.test(u))
      .slice(0, 5);
  }, [message.content]);

  const locked = bubbleTime && message.encryption_version === 1 && message.content == null && !message.e2ee_file_keys?.length;
  const gif = KLIPY_REGEX.test(message.content?.trim() ?? "");
  const media = bubbleTime && !isEditing && !locked && (gif || message.attachments?.some((att, index) => {
    const file = message.e2ee_file_keys?.[index];
    const mime = file?.mimeType ?? att.mime_type;
    return mime?.startsWith("image/") || (mime?.startsWith("video/") && (!file || !!att.thumb_url));
  }));
  const emojiOnly = bubbleTime && !message.attachments?.length &&
    /^\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*$/u.test(message.content?.trim() ?? "");
  const stamp = bubbleTime && (
    <span className="bubble-stamp">
      {message.edited_at && <span>{t("edited")}</span>}
      <time dateTime={message.created_at} title={formatFullDate(message.created_at)}>{bubbleTime}</time>
      {delivery && <DeliveryMark state={delivery} />}
    </span>
  );
  const msgClass = `msg${!isCompact ? " first-of-group" : " grouped"}${pickerSource ? " picker-open" : ""}${isMentioned ? " msg-mentioned" : ""}${isEditing ? " editing" : ""}`;
  const interactions = pending
    ? {}
    : {
        ...(swipeEnabled ? swipeHandlers : isMobile ? longPressHandlers : {}),
        onContextMenu: isMobile ? longPressHandlers.onContextMenu : handleContextMenu,
      };

  return (
    <div className={msgClass} {...interactions}>
      <div className="msg-row">
        {/* Group conversations show the author on the first bubble in a run. */}
        {showIdentity && <div className="msg-avatar">
          <button className="msg-avatar-btn" onClick={openProfileCard} aria-label={displayName} disabled={isAuthorDeleted}>
            <Avatar
              name={displayName}
              role={roleType}
              avatarUrl={isAuthorDeleted ? undefined : message.author?.avatar_url ?? undefined}
              size={bubbleTime ? 34 : 30}
            />
          </button>
        </div>}

        <div className={media ? "msg-body bubble-media" : "msg-body"}>
          {swipeEnabled && (
            <span className="bubble-reply-hint" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M10 5 3 12l7 7v-4c5 0 8 1 11 5-1-7-4-10-11-10z" /></svg>
            </span>
          )}
          {showIdentity && <div className="msg-meta">
            {!bubbleTime && <button className="msg-avatar-btn msg-avatar-inline" onClick={openProfileCard}>
              <Avatar
                name={displayName}
                role={roleType}
                avatarUrl={isAuthorDeleted ? undefined : message.author?.avatar_url ?? undefined}
                size={20}
              />
            </button>}
            <span
              className="msg-name"
              style={roleColor ? { color: roleColor } : undefined}
            >
              {displayName}
            </span>
            {userBadges.length > 0 && (
              <span className="msg-badges">
                {userBadges.map((ub) =>
                  ub.badge ? <BadgePill key={ub.id} badge={ub.badge} size="sm" /> : null
                )}
              </span>
            )}
            {!bubbleTime && <span
              className="msg-time"
              title={formatFullDate(message.created_at)}
            >
              {formatTime(message.created_at)}
            </span>}
          </div>}

          {/* Reply preview */}
          {message.reply_to_id && (
            <div className="msg-reply-preview" onClick={handleScrollToReply}
              role="button" tabIndex={0} onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleScrollToReply(); }
              }}>
              <div className="msg-reply-bar" />
              {message.referenced_message?.author ? (
                isReplyToBlocked ? (
                  <span className="msg-reply-deleted">{t("blockedMessageReply")}</span>
                ) : (
                <>
                  <span className="msg-reply-author">
                    {message.referenced_message.author.deleted_at
                      ? t("deletedUser", { ns: "common" })
                      : (message.referenced_message.author.display_name ??
                        message.referenced_message.author.username)}
                  </span>
                  <span className="msg-reply-content">
                    {message.referenced_message.content
                      ? mentionsToText(message.referenced_message.content, members, roles)
                      : t("noContent")}
                  </span>
                </>
                )
              ) : (
                <span className="msg-reply-deleted">{t("replyDeleted")}</span>
              )}
            </div>
          )}

          {/* Pin indicator */}
          {isPinned && (
            <div className="msg-pin-indicator">
              <svg style={{ width: 12, height: 12 }} fill="currentColor" viewBox="0 0 24 24" stroke="none">
                <path d="M16 4v4l2 2v4h-5v6l-1 1-1-1v-6H6v-4l2-2V4a1 1 0 011-1h6a1 1 0 011 1z" />
              </svg>
              <span>{t("pinnedMessages")}</span>
            </div>
          )}

          {/* Content */}
          {isEditing ? (
            <div className="msg-edit-area">
              {editMentionQuery !== null && mode !== "dm" && (
                <MentionAutocomplete
                  query={editMentionQuery}
                  serverId={serverId}
                  participants={mode === "voice" ? members : undefined}
                  onSelect={handleEditMentionSelect}
                  onClose={() => { setEditMentionQuery(null); editMentionStartRef.current = -1; }}
                />
              )}
              <textarea
                ref={setEditTextareaRef}
                value={editContent}
                onChange={handleEditChange}
                onKeyDown={(e) => {
                  if (editMentionQuery !== null) {
                    if (["Enter", "Tab", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) return;
                  }
                  // Touch has no Shift+Enter and no Escape — the footer buttons take over.
                  if (e.key === "Enter" && !e.shiftKey && !isTouch) {
                    e.preventDefault();
                    handleEditSave();
                  }
                  if (e.key === "Escape") handleEditCancel();
                }}
                className="msg-edit-textarea"
                rows={1}
                autoFocus
              />
              <div className="msg-edit-footer">
                <div className="msg-edit-emoji-wrap">
                  <button
                    type="button"
                    className="msg-edit-emoji-btn"
                    onClick={() => setEditEmojiOpen((v) => !v)}
                    title={t("emoji")}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                      <line x1="9" y1="9" x2="9.01" y2="9" />
                      <line x1="15" y1="9" x2="15.01" y2="9" />
                    </svg>
                  </button>
                  {editEmojiOpen && (
                    <EmojiPicker
                      onSelect={handleEditEmojiSelect}
                      onClose={() => setEditEmojiOpen(false)}
                      column
                    />
                  )}
                </div>
                {isTouch ? (
                  <div className="msg-edit-actions">
                    <button type="button" className="msg-edit-cancel-btn" onClick={handleEditCancel}>
                      {t("editCancelButton")}
                    </button>
                    <button type="button" className="msg-edit-save-btn" onClick={handleEditSave}>
                      {t("editSaveButton")}
                    </button>
                  </div>
                ) : (
                  <p className="msg-edit-hint">
                    escape = {t("editCancel", "cancel")}, enter = {t("editSave", "save")}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className={emojiOnly ? "msg-text bubble-emoji" : "msg-text"}>
              {locked ? <span className="bubble-locked">{t("encryptedMessage", { ns: "e2ee" })}</span>
                : renderContent(message.content)}
              {previewUrls.length > 0 && (
                <span className="msg-link-previews">
                  {previewUrls.map((url) => (
                    <LinkPreviewCard key={url} url={url} />
                  ))}
                </span>
              )}
              {!bubbleTime && message.edited_at && (
                <span className="msg-edited">
                  {t("edited")}
                </span>
              )}
              {!bubbleTime && delivery && <DeliveryMark state={delivery} />}
              {bubbleTime && !message.attachments?.length && stamp}
              {!bubbleTime && isCompact && (
                <span className="msg-gtime" title={formatFullDate(message.created_at)}>
                  {formatTime(message.created_at)}
                </span>
              )}
            </div>
          )}

          {/* Attachments */}
          {!locked && <MessageAttachments openMedia={pending ? null : openMedia} message={message} phone={!!bubbleTime} stamp={media ? stamp : null} />}
          {!media && !!message.attachments?.length && stamp}

          {pending && <PendingMessageStatus pending={pending} />}

          {supportsRepliesAndReactions && !pending && (
            <MessageReactions
              message={message}
              pickerSource={pickerSource}
              onPickerOpen={() => setPickerSource("bar")}
              onPickerClose={() => setPickerSource(null)}
              onReaction={handleReaction}
            />
          )}
        </div>

        {(!bubbleTime || electron) && !isEditing && !pending && (
          <MessageHoverActions
            isOwner={isOwner}
            isPinned={isPinned}
            canManageMessages={canManageMessages}
            pickerSource={pickerSource}
            onReply={handleReply}
            onReaction={handleReaction}
            onPickerOpen={() => setPickerSource("hover")}
            onPickerClose={() => setPickerSource(null)}
            onPinToggle={handlePinToggle}
            onEditStart={() => {
              setEditContent(message.content ?? "");
              setIsEditing(true);
            }}
            onDelete={handleDelete}
            onReport={() => setReportOpen(true)}
            showReport={canReport}
            showReply={supportsRepliesAndReactions}
            showReactions={supportsRepliesAndReactions}
            showPin={mode !== "voice"}
          />
        )}
      </div>

      {/* Context Menu */}
      <ContextMenu state={menuState} onClose={closeMenu} />

      {/* Mobile message actions bottom sheet — opens on long-press */}
      {isMobile && !pending && (
        <MobileMessageActions
          isOpen={mobileActionsOpen}
          onClose={() => setMobileActionsOpen(false)}
          message={message}
          onReply={canSend && supportsRepliesAndReactions ? handleReply : undefined}
          onPinToggle={mode === "voice" ? undefined : handlePinToggle}
          onEdit={() => {
            setEditContent(message.content ?? "");
            setIsEditing(true);
          }}
          onDelete={handleDelete}
          onReport={() => setReportOpen(true)}
          canReport={canReport}
          onReaction={supportsRepliesAndReactions ? handleReaction : undefined}
          onCopy={() => {
            if (message.content) copyToClipboard(message.content);
          }}
          canManageMessages={canManageMessages}
          isPinned={isPinned}
        />
      )}

      {reportOpen && message.author && (
        <ReportModal
          userId={message.user_id}
          username={message.author.username}
          message={{
            kind: mode === "dm" ? "dm" : mode === "voice" ? "voice" : "channel",
            id: message.id,
            excerpt: (message.content ?? "").slice(0, REPORT_EXCERPT_MAX),
            encrypted: message.encryption_version === 1,
          }}
          onClose={() => setReportOpen(false)}
        />
      )}

      {profileTarget && (
        <MemberCard
          member={member}
          user={profileTarget.user}
          position={{ top: profileTarget.top, left: profileTarget.left }}
          onClose={() => setProfileTarget(null)}
        />
      )}
    </div>
  );
}

export default Message;
