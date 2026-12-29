/** Message — Renders a single message. Works in both channel and DM via ChatContext. */

import { memo, useState, useMemo, useCallback, useContext } from "react";
import { useTranslation } from "react-i18next";
import { formatMessageTime, formatFullDateTime } from "../../utils/dateFormat";
import MessageReplyPreview from "./MessageReplyPreview";
import { useToastStore } from "../../stores/toastStore";
import { useAuthStore } from "../../stores/authStore";
import type { ChatContextValue, ChatMessage } from "../../hooks/useChatContext";
import { copyToClipboard, isElectron } from "../../utils/constants";
import { useConfirm } from "../../hooks/useConfirm";
import { useContextMenu } from "../../hooks/useContextMenu";
import { useLongPress } from "../../hooks/useLongPress";
import { useSwipeReply } from "./useSwipeReply";
import type { ContextMenuItem } from "../../hooks/useContextMenu";
import Avatar from "../shared/Avatar";
import BadgePill from "../shared/BadgePill";
import ContextMenu from "../shared/ContextMenu";
import MessageEditor from "./MessageEditor";
import InviteCard from "./InviteCard";
import LinkPreviewCard from "./LinkPreviewCard";
import MemberCard from "../members/MemberCard";
import { OpenMedia } from "../viewers/mediaContext";
import { isGifLink, messageLine } from "../../utils/messageText";
import MessageAttachments from "./MessageAttachments";
import MessageHoverActions from "./MessageHoverActions";
import MessageReactions from "./MessageReactions";
import MobileMessageActions from "./MobileMessageActions";
import PendingMessageStatus from "./PendingMessageStatus";
import DeliveryMark from "./DeliveryMark";
import { authorDisplayName } from "../../utils/deletedUser";
import { deliveryState } from "../../utils/deliveryState";
import { mentionsToText } from "../../utils/mentions";
import ReportModal from "../shared/ReportModal";
import StickerCard from "../stickers/StickerCard";
import StickerPicture from "../stickers/StickerPicture";
import { useStickerStore } from "../../stores/stickerStore";
import type { StickerSource } from "../../api/stickers";
import { REPORT_EXCERPT_MAX } from "../../api/report";
import { useUserBadges } from "../../hooks/useUserBadges";
import type { useMessageDirectory } from "./useMessageDirectory";
import type { PendingMessage } from "../../stores/outboxStore";
import type { MemberWithRoles, User } from "../../types";

/** Invite pattern */
const INVITE_REGEX = /^https?:\/\/[^\s/]+\/invite\/([a-f0-9]{16})$/i;


export type MessageActions = Pick<ChatContextValue,
  "mode" | "serverId" | "supportsRepliesAndReactions" | "editMessage" |
  "deleteMessage" | "toggleReaction" | "setReplyingTo" | "setScrollToMessageId" |
  "pinMessage" | "unpinMessage" | "isMessagePinned" | "canSend" |
  "canManageMessages" | "showRoleColors" | "members" | "participants">;

type MessageProps = {
  actions: MessageActions;
  directory: ReturnType<typeof useMessageDirectory>;
  isMobile: boolean;
  isTouch: boolean;
  actionsOpen: boolean;
  selectActions: (id: string | null) => void;
  message: ChatMessage;
  /** Consecutive message from same author? (compact mode) */
  isCompact: boolean;
  /** Bubble layouts put a short time beside the content. */
  bubbleClock?: Intl.DateTimeFormat;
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

function Message({ actions, directory, message, isCompact, pending, bubbleClock, isMobile, isTouch, actionsOpen, selectActions }: MessageProps) {
  const { t, i18n } = useTranslation("chat");
  const bubbleTime = bubbleClock?.format(new Date(message.created_at));
  const currentUser = useAuthStore((s) => s.user);

  const openMedia = useContext(OpenMedia);

  // ChatContext — abstracts channel vs DM store differences
  const {
    mode,
    supportsRepliesAndReactions = true,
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
  } = actions;

  const { roles, roleById, roleByName, memberById, memberByName } = directory;
  const electron = isElectron();
  const confirm = useConfirm();
  const { menuState, openMenu, closeMenu } = useContextMenu();
  const [isEditing, setIsEditing] = useState(false);
  const startEdit = () => setIsEditing(true);
  const [pickerSource, setPickerSource] = useState<"bar" | "hover" | null>(null);
  const togglePicker = (source: "bar" | "hover") => setPickerSource((held) => (held === source ? null : source));
  const [reportOpen, setReportOpen] = useState(false);
  const [stickerOpen, setStickerOpen] = useState(false);
  const { sticker } = message;
  const hasStickers = useStickerStore((s) => s.available);
  /** An admin took it down, before this message was read or since. */
  const isStickerGone = useStickerStore((s) => !!sticker && (!!sticker.removed || s.removedIds.has(sticker.id)));
  /** Where a sticker can be saved from. */
  const stickerKind = !!sticker && !isStickerGone && hasStickers && !pending && mode !== "voice" && mode;
  const [profileTarget, setProfileTarget] = useState<{ user: User; top: number; left: number; source?: HTMLElement } | null>(null);

  const isOwner = currentUser?.id === message.user_id;
  // Report: other users' messages only; a deleted author has nothing left to eject.
  const canReport = !isOwner && !!message.author && !message.author.deleted_at;
  // Role info — skipped in DM where showRoleColors=false, members=[]
  const member = showRoleColors ? memberById.get(message.user_id) : undefined;
  const roleType = getRoleType(member);
  const roleColor = getHighestRoleColor(member);

  const showIdentity = !bubbleTime || (!isCompact && !isOwner && (mode !== "dm" || !!message.author?.deleted_at));
  const userBadges = useUserBadges(message.user_id, showIdentity);

  const supportsPins = mode !== "voice" && !!(pinMessage && unpinMessage && (mode === "dm" || mode === "group" || isMessagePinned));
  const isPinned = (mode === "dm" || mode === "group" ? message.is_pinned : isMessagePinned?.(message.id)) ?? false;
  const delivery = deliveryState(isOwner, mode, pending, message);

  // Check if current user is mentioned (user mention or role mention)
  const currentMember = currentUser && memberById.get(currentUser.id);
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

  /** Delete with confirmation dialog */
  async function handleDelete() {
    const ok = await confirm({
      message: t("deleteMessageConfirm"),
      confirmLabel: t("deleteMessage"),
      danger: true,
    });
    if (ok) await deleteConfirmed();
  }

  async function deleteConfirmed() {
    if (!await deleteMessage(message.id).catch(() => false)) {
      useToastStore.getState().addToast("error", t("deleteMessageFailed"));
    }
  }

  /** Toggle pin/unpin */
  async function handlePinToggle() {
    if (!supportsPins) return;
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
  function openProfileCard(e: React.MouseEvent<HTMLButtonElement>) {
    // A deleted account keeps its old name and avatar on the row; the card would show them.
    if (!message.author || isAuthorDeleted) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setProfileTarget({ source: e.currentTarget, user: message.author, top: rect.top, left: rect.right + 8 });
  }

  function copy(text: string) {
    return copyToClipboard(text).catch(() => useToastStore.getState().addToast("error", t("servers:inviteCopyFailed")));
  }

  const menu = {
    isPinned,
    onReply: supportsRepliesAndReactions && canSend ? handleReply : undefined,
    onReaction: supportsRepliesAndReactions ? handleReaction : undefined,
    onCopy: message.content && !sticker ? () => copy(mentionsToText(message.content ?? "", members, roles)) : undefined,
    onSaveSticker: stickerKind ? () => void saveSticker(stickerKind) : undefined,
    onPinToggle: supportsPins && canManageMessages ? handlePinToggle : undefined,
    onEdit: isOwner && !sticker ? startEdit : undefined,
    onDelete: isOwner || (canManageMessages && mode !== "group") ? deleteConfirmed : undefined,
    onReport: canReport ? () => setReportOpen(true) : undefined,
  };

  async function saveSticker(kind: StickerSource["kind"]) {
    if (await useStickerStore.getState().save({ kind, message_id: message.id })) useToastStore.getState().addToast("success", t("stickerKept"));
  }

  /** Right-click context menu */
  function handleContextMenu(e: React.MouseEvent) {
    const items: ContextMenuItem[] = [];

    if (menu.onReply) items.push({ label: t("replyMessage"), onClick: menu.onReply });
    if (menu.onReaction) items.push({ label: t("addReaction"), onClick: () => setPickerSource("bar") });
    if (menu.onCopy) items.push({ label: t("copyMessage"), onClick: menu.onCopy });
    if (menu.onSaveSticker) items.push({ label: t("stickerSave"), onClick: menu.onSaveSticker });
    if (menu.onPinToggle) items.push({
      label: isPinned ? t("unpinMessage") : t("pinMessage"), onClick: menu.onPinToggle, separator: true,
    });
    if (menu.onEdit) items.push({ label: t("editMessage"), onClick: menu.onEdit, separator: !menu.onPinToggle });
    if (menu.onDelete) items.push({ label: t("deleteMessage"), onClick: handleDelete, danger: true });
    if (menu.onReport) items.push({
      label: t("reportMessage"), onClick: menu.onReport, danger: true, separator: true,
    });

    // Copy ID — everyone (debug/power user)
    items.push({
      label: t("copyId"),
      onClick: () => copy(message.id),
      separator: true,
    });

    openMenu(e, items);
  }

  // Long-press — opens bottom sheet on mobile instead of context menu
  const longPressHandlers = useLongPress(
    useCallback(() => selectActions(message.id), [selectActions, message.id]),
    { delay: 500 }
  );
  const swipeEnabled = !!bubbleTime && !electron && !!menu.onReply && !pending && !isEditing;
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
    if (isGifLink(trimmed)) {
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
              @{authorDisplayName(member)}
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
        const mentionedMember = memberByName.get(name);
        if (mentionedMember) {
          return (
            <span key={i} className="msg-mention">
              @{authorDisplayName(mentionedMember)}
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
      .filter((u) => !INVITE_REGEX.test(u) && !isGifLink(u))
      .slice(0, 5);
  }, [message.content]);

  const locked = bubbleTime && message.encryption_version === 1 && message.content == null && !message.e2ee_file_keys?.length;
  const gif = isGifLink(message.content);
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
      {delivery && <DeliveryMark state={delivery} isGroup={mode === "group"} />}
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

        <div className={media ? "msg-body bubble-media" : bubbleTime && sticker ? "msg-body bubble-sticker" : "msg-body"}>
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
            <MessageReplyPreview message={message} members={members} roles={roles} onJump={handleScrollToReply} />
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
            <MessageEditor message={message} actions={actions} roles={roles} isTouch={isTouch} onClose={() => setIsEditing(false)} />
          ) : (
            <div className={emojiOnly ? "msg-text bubble-emoji" : "msg-text"}>
              {sticker ? (stickerKind ? (
                <button type="button" className="msg-sticker" aria-label={t("sticker")} aria-haspopup="dialog"
                  onClick={() => setStickerOpen(true)}>
                  <StickerPicture sticker={sticker} label="" />
                </button>
              ) : (
                <span className={pending ? "msg-sticker sticker-arrives" : "msg-sticker"}>
                  <StickerPicture sticker={sticker} label={t(isStickerGone ? "stickerRemoved" : "sticker")} />
                </span>
              )) : locked ? <span className="bubble-locked">{t("encryptedMessage", { ns: "e2ee" })}</span>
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
              {!bubbleTime && delivery && <DeliveryMark state={delivery} isGroup={mode === "group"} />}
              {bubbleTime && !message.attachments?.length && stamp}
              {!bubbleTime && isCompact && (
                <span className="msg-gtime" title={formatFullDate(message.created_at)}>
                  {formatTime(message.created_at)}
                </span>
              )}
            </div>
          )}

          {/* Attachments */}
          {!locked && !!message.attachments?.length && <MessageAttachments pending={!!pending} openMedia={pending ? null : openMedia} message={message} phone={!!bubbleTime} stamp={media ? stamp : null} />}
          {!media && !!message.attachments?.length && stamp}

          {pending && <PendingMessageStatus pending={pending} />}

          {supportsRepliesAndReactions && !pending && (
            <MessageReactions
              message={message}
              pickerSource={pickerSource}
              onPickerToggle={() => togglePicker("bar")}
              onPickerClose={() => setPickerSource(null)}
              onReaction={handleReaction}
            />
          )}
        </div>

        {(!bubbleTime || electron) && !isEditing && !pending && (
          <MessageHoverActions
            {...menu}
            pickerSource={pickerSource}
            onPickerToggle={() => togglePicker("hover")}
            onPickerClose={() => setPickerSource(null)}
          />
        )}
      </div>

      {/* Context Menu */}
      <ContextMenu state={menuState} onClose={closeMenu} />

      {/* Mobile message actions bottom sheet — opens on long-press */}
      {actionsOpen && isMobile && !pending && (
        <MobileMessageActions
          isOpen
          onClose={() => selectActions(null)}
          {...menu}
        />
      )}

      {reportOpen && message.author && (
        <ReportModal
          userId={message.user_id}
          username={message.author.username}
          message={{
            ...(mode === "group" ? { kind: "group" as const, membershipId: message.groupMembership ?? "" }
              : { kind: mode === "dm" ? "dm" as const : mode === "voice" ? "voice" as const : "channel" as const }),
            id: message.id,
            excerpt: messageLine(message, members, roles).slice(0, REPORT_EXCERPT_MAX),
            encrypted: message.encryption_version === 1,
          }}
          onClose={() => setReportOpen(false)}
        />
      )}

      {stickerOpen && stickerKind && sticker && (
        <StickerCard sticker={sticker} source={{ kind: stickerKind, message_id: message.id }} onClose={() => setStickerOpen(false)} />
      )}

      {profileTarget && (
        <MemberCard
          member={member}
          source={profileTarget.source}
          user={profileTarget.user}
          position={{ top: profileTarget.top, left: profileTarget.left }}
          onClose={() => setProfileTarget(null)}
        />
      )}
    </div>
  );
}

export default memo(Message);
