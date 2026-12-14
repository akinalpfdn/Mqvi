/** MemberCard — Unified user profile popover. Works in server context (with roles/mod)
 *  and global context (DM sidebar, friend list — no server-specific sections). */

import { useOpenDirectChat } from "../../hooks/useOpenDirectChat";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { MemberWithRoles, User } from "../../types";
import { useProfileMotion, type ProfileSource } from "./useProfileMotion";
import Avatar from "../shared/Avatar";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import RoleBadge from "./RoleBadge";
import RoleEditorPopup from "./RoleEditorPopup";
import BadgeAssignModal from "./BadgeAssignModal";
import BadgePill from "../shared/BadgePill";
import { useUserBadges } from "../../hooks/useUserBadges";
import { useLogout } from "../../hooks/useLogout";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useActiveMembers, useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import { useVoiceModeration, useVoiceModerationStore } from "../../stores/voiceModerationStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import { useFriendStore } from "../../stores/friendStore";
import { useBlockStore } from "../../stores/blockStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useConfirm } from "../../hooks/useConfirm";
import { hasPermission, Permissions } from "../../utils/permissions";
import { isAuthorDeleted } from "../../utils/deletedUser";
import ReportModal from "../shared/ReportModal";
import BlockConfirmDialog from "../shared/BlockConfirmDialog";

/**
 * The date, or null when there is none to show: absent, unparsable, or Go's zero time
 * (0001-01-01), which is what the server sends for a user it did not load the date of — a message
 * author, for one. Those used to read "Joined 1/1/1".
 */
function knownDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2000 ? null : date;
}

const BADGE_ADMIN_USER_ID = "95a8b295072f98a5";

const SELF_STATUS_OPTIONS: {
  value: "online" | "idle" | "dnd" | "offline";
  labelKey: string;
  colorClass: string;
}[] = [
  { value: "online", labelKey: "online", colorClass: "ub-sp-green" },
  { value: "idle", labelKey: "idle", colorClass: "ub-sp-yellow" },
  { value: "dnd", labelKey: "dnd", colorClass: "ub-sp-red" },
  { value: "offline", labelKey: "invisible", colorClass: "ub-sp-gray" },
];

type MemberCardProps = {
  source?: ProfileSource;
  member?: MemberWithRoles;
  user?: User;
  position: { top: number; left: number };
  onClose: () => void;
};

function MemberCard({ member, user: userProp, position, source, onClose }: MemberCardProps) {
  const phone = useUIStore((s) => s.singleConversation);
  const { t } = useTranslation("common");
  const { t: tSettings } = useTranslation("settings");
  const logout = useLogout();
  const confirm = useConfirm();
  const cardRef = useRef<HTMLDivElement>(null);
  const currentUser = useAuthStore((s) => s.user);

  const activeMembers = useActiveMembers();
  // A card opened from a bare user (a message author, a voice tile, a call peer) is still the open
  // server's member card when they belong to it: roles, moderation and the real join date.
  const resolvedMember = member ?? (userProp ? activeMembers.find((m) => m.id === userProp.id) : undefined);

  // Derive common fields from member or user prop. The hooks below run for every render, with or
  // without a user (the early return comes after them), so they get the id alone, empty when absent.
  const target = resolvedMember ?? userProp;
  const userId = target?.id ?? "";

  const currentMember = activeMembers.find((m) => m.id === currentUser?.id);
  const myPerms = currentMember?.effective_permissions ?? 0;
  const { t: tVoice } = useTranslation("voice");
  const activeServerId = useServerStore((s) => s.activeServerId);
  const moderation = useVoiceModeration(activeServerId, userId);

  const friends = useFriendStore((s) => s.friends);
  const incoming = useFriendStore((s) => s.incoming);
  const outgoing = useFriendStore((s) => s.outgoing);

  const [section, setSection] = useState<"profile" | "actions" | "moderation">("profile");
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [showBadgeAssign, setShowBadgeAssign] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showBlockConfirm, setShowBlockConfirm] = useState(false);

  const isBlocked = useBlockStore((s) => s.blockedUserIds.includes(userId));
  const chat = useOpenDirectChat(phone);
  const dmPeer = useDMStore((s) => phone ? s.channels.find((ch) => ch.other_user.id === userId) : undefined);
  const blockUser = useBlockStore((s) => s.blockUser);
  const unblockUser = useBlockStore((s) => s.unblockUser);

  const userBadges = useUserBadges(userId);

  const manualStatus = useAuthStore((s) => s.manualStatus);
  const setManualStatus = useAuthStore((s) => s.setManualStatus);

  // Read by the outside-click listener; written after commit, never during render.
  const childModalOpenRef = useRef(false);
  const childModalOpen = showBadgeAssign || showRoleEditor || showReport || showBlockConfirm;
  useLayoutEffect(() => {
    childModalOpenRef.current = childModalOpen;
  }, [childModalOpen]);

  useLayoutEffect(() => {
    if (phone) return;
    const card = cardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const pad = 8;
    let { top, left } = position;

    if (top + rect.height > window.innerHeight - pad) {
      top = window.innerHeight - rect.height - pad;
    }
    if (top < pad) top = pad;
    if (left < pad) left = pad;
    if (left + rect.width > window.innerWidth - pad) {
      left = window.innerWidth - rect.width - pad;
    }

    card.style.top = `${top}px`;
    card.style.left = `${left}px`;
  }, [phone, position]);

  const dismiss = useProfileMotion(source, cardRef, onClose);
  useBackHandler(dismiss, !phone);

  useEffect(() => {
    if (phone) return;
    function handleClick(e: MouseEvent) {
      if (childModalOpenRef.current) return;
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        dismiss();
      }
    }

    const frameId = requestAnimationFrame(() => {
      document.addEventListener("mousedown", handleClick);
    });

    return () => {
      cancelAnimationFrame(frameId);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [phone, dismiss]);

  // A deleted account's row still holds its old name, avatar and status: never shown on a card.
  if (!target || isAuthorDeleted(target) || isAuthorDeleted(userProp) || dmPeer?.other_user.deleted_at) return null;

  const username = target.username;
  const displayName = target.display_name;
  const avatarUrl = target.avatar_url;
  const customStatus = target.custom_status;
  const createdAt = target.created_at;
  // Kick, ban and role edits act on the open server (activeServerId). They show only on a card
  // opened from that server's own member — the member list, a channel message — never on one found
  // by id from a DM, a friend row, a call or another server's voice preview.
  const isServerContext = !!member;
  const isMe = currentUser?.id === userId;

  function handleSetStatus(status: "online" | "idle" | "dnd" | "offline") {
    setManualStatus(status);
    useVoiceStore.getState()._wsSend?.("presence_update", { status, is_auto: false });
    onClose();
  }
  const canKick = isServerContext && !isMe && hasPermission(myPerms, Permissions.KickMembers);
  const canBan = isServerContext && !isMe && hasPermission(myPerms, Permissions.BanMembers);
  const canManageRoles = isServerContext && !isMe && hasPermission(myPerms, Permissions.ManageRoles);
  // Role permission, not a channel's: the flags hold in the whole server. Nobody lifts a mute set on
  // them, except the owner, whom nobody else may.
  const isOwner = currentMember?.roles.some((r) => r.is_owner) ?? false;
  const canServerMute = isServerContext && !!activeServerId && hasPermission(myPerms, Permissions.MuteMembers) && (!isMe || (isOwner && moderation.server_muted));
  const canServerDeafen = isServerContext && !!activeServerId && hasPermission(myPerms, Permissions.DeafenMembers) && (!isMe || (isOwner && moderation.server_deafened));
  const isBadgeAdmin = currentUser?.id === BADGE_ADMIN_USER_ID;
  const canModerate = canKick || canBan || canServerMute || canServerDeafen;
  const hasModActions = canModerate || canManageRoles;
  const detail = phone && section !== "profile" && (section === "actions" || canModerate);
  const showProfile = () => setSection("profile");
  const more = t("dm:moreActions");
  const detailTitle = section === "actions" ? more : t("moderation");

  const isFriend = friends.some((f) => f.user_id === userId);
  const outReq = outgoing.find((r) => r.user_id === userId);
  const inReq = incoming.find((r) => r.user_id === userId);

  // @everyone (default role) is implicit for all members — don't show it as a badge.
  const sortedRoles = resolvedMember ? resolvedMember.roles.filter((r) => !r.is_default).sort((a, b) => b.position - a.position) : [];
  const joinDate = knownDate(createdAt)?.toLocaleDateString() ?? null;

  async function handleKick() {
    const ok = await confirm({
      message: t("confirmKick", { username }),
      confirmLabel: t("kick"),
      danger: true,
    });
    if (!ok) return;
    await useMemberStore.getState().kickMember(userId);
    onClose();
  }

  async function handleBan() {
    const ok = await confirm({
      message: t("confirmBan", { username }),
      confirmLabel: t("ban"),
      danger: true,
    });
    if (!ok) return;
    await useMemberStore.getState().banMember(userId, "");
    onClose();
  }

  function handleServerMute() {
    if (activeServerId) void useVoiceModerationStore.getState().setModeration(activeServerId, userId, { server_muted: !moderation.server_muted });
  }

  function handleServerDeafen() {
    if (activeServerId) void useVoiceModerationStore.getState().setModeration(activeServerId, userId, { server_deafened: !moderation.server_deafened });
  }

  async function handleSendMessage() {
    if (phone) return chat.open(userId, displayName ?? username, onClose);
    const channelId = await useDMStore.getState().createOrGetChannel(userId);
    if (channelId) {
      useUIStore.getState().openTab(channelId, "dm", displayName ?? username);
    }
    onClose();
  }

  function handleVoiceCall() {
    useP2PCallStore.getState().initiateCall(userId, "voice");
    onClose();
  }

  function handleVideoCall() {
    useP2PCallStore.getState().initiateCall(userId, "video");
    onClose();
  }

  async function handleFriendAction() {
    if (isFriend) {
      const ok = await confirm({
        message: t("confirmRemoveFriend", { username }),
        confirmLabel: t("removeFriend"),
        danger: true,
      });
      if (ok) await useFriendStore.getState().removeFriend(userId);
    } else if (outReq) {
      await useFriendStore.getState().declineRequest(outReq.id);
    } else if (inReq) {
      await useFriendStore.getState().acceptRequest(inReq.id);
    } else {
      await useFriendStore.getState().sendRequest(username);
    }
  }

  function getFriendLabel(): string {
    if (isFriend) return t("removeFriend");
    if (outReq) return t("cancelRequest");
    if (inReq) return t("acceptRequest");
    return t("addFriend");
  }

  function renderFriendIcon() {
    if (isFriend) {
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4-4v2" /><circle cx="8.5" cy="7" r="4" /><line x1="18" y1="11" x2="23" y2="11" />
        </svg>
      );
    }
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 21v-2a4 4 0 00-4-4H5a4 4 0 00-4-4v2" /><circle cx="8.5" cy="7" r="4" /><line x1="20" y1="8" x2="20" y2="14" /><line x1="17" y1="11" x2="23" y2="11" />
      </svg>
    );
  }

  const avatar = (
    <Avatar
      name={displayName ?? username}
      avatarUrl={avatarUrl}
      size={phone ? 52 : 80}
      isCircle
    />
  );
  const card = (
      <div
        ref={cardRef}
        className={phone ? "mc-sheet" : "member-card"}
        role="dialog"
        aria-label={t("userProfile")}
        style={phone ? undefined : position}
      >
        {/* Header bar */}
        <div className="mc-header">
          <svg className="mc-header-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" /><circle cx="12" cy="7" r="4" />
          </svg>
          <span className="mc-header-title">{t("userProfile")}</span>
          <button className="mc-header-close" onClick={dismiss} aria-label={t("close")}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* User badges */}
        {userBadges.length > 0 && (
          <div className="mc-badges-top">
            {userBadges.map((ub) => {
              const badge = ub.badge;
              if (!badge) return null;
              return <BadgePill key={ub.id} badge={badge} size="md" />;
            })}
          </div>
        )}

        {!phone && <div className="mc-avatar-area"><div className="mc-avatar-ring">{avatar}</div></div>}

        <div className="mc-body">
          {phone && <div className="mc-avatar-ring">{avatar}</div>}
          <div className="mc-identity">
            <div className="mc-name">{displayName ?? username}</div>
            {displayName && <div className="mc-username">@{username}</div>}
            {customStatus && <div className="mc-custom-status">{customStatus}</div>}
            {joinDate && (
            <div className="mc-join-date">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <span>{t("joinedAt", { date: joinDate })}</span>
            </div>
            )}
          </div>

          {/* Roles (server context only) */}
          {sortedRoles.length > 0 && (
            <div className="mc-roles">
              {sortedRoles.map((role) => (
                <RoleBadge key={role.id} role={role} />
              ))}
            </div>
          )}

          {/* Self status picker */}
          {isMe && (
            <>
              <div className="mc-divider" />
              <div className="mc-section-title">{t("setStatus")}</div>
              <div className="mc-status-list">
                {SELF_STATUS_OPTIONS.map((opt) => {
                  const isActive = manualStatus === opt.value;
                  return (
                    <button
                      key={opt.value}
                      className={`mc-status-item${isActive ? " active" : ""}`}
                      onClick={() => handleSetStatus(opt.value)}
                      type="button"
                    >
                      <span className={`ub-sp-dot ${opt.colorClass}`} />
                      <span className="mc-status-label">{t(opt.labelKey)}</span>
                      {isActive && (
                        <svg className="mc-status-check" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {detail && (
            <button type="button" className="inbox-actions-back" aria-label={detailTitle + ", " + t("back")} onClick={showProfile}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
              <span>{detailTitle}</span>
            </button>
          )}

          {chat.failed && <p role="alert">{t("dm:openFailed")}</p>}

          {/* User Actions */}
          {!isMe && (!phone || !isBlocked || detail) && (!detail || section === "actions") && (
            <>
              <div className="mc-divider" />
              {!phone && <div className="mc-section-title">{t("userActions")}</div>}
              <div className={phone && !detail ? "mc-actions mc-contact" : "mc-actions"}>
                {!detail && <>
                  <button className="mc-btn mc-btn-primary" disabled={chat.opening} onClick={handleSendMessage}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z" />
                    </svg>
                    <span>{t("sendMessage")}</span>
                  </button>
                  <button className="mc-btn mc-btn-default" disabled={chat.opening} onClick={handleVoiceCall}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6 19.79 19.79 0 01-3.07-8.67A2 2 0 014.11 2h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" />
                    </svg>
                    <span>{t("voiceCall")}</span>
                  </button>
                  <button className="mc-btn mc-btn-default" disabled={chat.opening} onClick={handleVideoCall}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9.75a2.25 2.25 0 002.25-2.25V7.5a2.25 2.25 0 00-2.25-2.25H4.5A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z" />
                    </svg>
                    <span>{t("videoCall")}</span>
                  </button>
                </>}
                {(!phone || detail) && <>
                  {(!phone || !isBlocked) && <button
                    className={`mc-btn${isFriend ? " mc-btn-danger" : " mc-btn-default"}`}
                    onClick={handleFriendAction}
                  >
                    {renderFriendIcon()}
                    <span>{getFriendLabel()}</span>
                  </button>}
                  {isBadgeAdmin && (
                    <button
                      className="mc-btn mc-btn-default"
                      onClick={() => setShowBadgeAssign(true)}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="8" r="7" /><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88" />
                      </svg>
                      <span>{t("assignBadge")}</span>
                    </button>
                  )}
                  <button
                    className={`mc-btn${isBlocked ? " mc-btn-default" : " mc-btn-danger"}`}
                    onClick={async () => {
                      if (isBlocked) {
                        await unblockUser(userId);
                      } else {
                        setShowBlockConfirm(true);
                      }
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                    </svg>
                    <span>{isBlocked ? t("unblock") : t("block")}</span>
                  </button>
                  <button
                    className="mc-btn mc-btn-danger"
                    onClick={() => setShowReport(true)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" />
                    </svg>
                    <span>{t("report")}</span>
                  </button>
                </>}
              </div>
            </>
          )}

          {/* Badge admin action when viewing own card */}
          {isBadgeAdmin && isMe && (
            <>
              <div className="mc-divider" />
              <div className="mc-actions">
                <button
                  className="mc-btn mc-btn-default"
                  style={{ gridColumn: "1/-1" }}
                  onClick={() => setShowBadgeAssign(true)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="8" r="7" /><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88" />
                  </svg>
                  <span>{t("assignBadge")}</span>
                </button>
              </div>
            </>
          )}

          {phone && !detail && (!isMe || hasModActions) && (
            <div className="mc-links">
              {canManageRoles && <button onClick={() => setShowRoleEditor(true)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="6" /><path d="m8 14-1 8 5-3 5 3-1-8" /></svg>
                {t("editRoles")}
              </button>}
              {canModerate && <button onClick={() => setSection("moderation")}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6zM9 12l2 2 4-4" /></svg>
                {t("moderation")}
              </button>}
              {!isMe && <button onClick={() => setSection("actions")}>
                <svg viewBox="0 0 24 24" strokeWidth="3" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
                {more}
              </button>}
            </div>
          )}

          {/* Moderation (server context only) */}
          {hasModActions && (!phone || (detail && section === "moderation")) && (
            <>
              <div className="mc-divider" />
              {!phone && <div className="mc-section-title-row">
                <span className="mc-section-title">{t("moderation")}</span>
                <span className="mc-admin-tag">{t("adminAccess")}</span>
              </div>}
              <div className="mc-actions">
                {canServerMute && (
                  <button className="mc-btn mc-btn-default" onClick={handleServerMute}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4M12 15a3 3 0 003-3V5a3 3 0 00-6 0v7a3 3 0 003 3z" />
                      {!moderation.server_muted && <path d="M3 3l18 18" />}
                    </svg>
                    <span>{moderation.server_muted ? tVoice("serverUnmute") : tVoice("serverMute")}</span>
                  </button>
                )}
                {canServerDeafen && (
                  <button className="mc-btn mc-btn-default" onClick={handleServerDeafen}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 18v-6a9 9 0 0118 0v6M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
                      {!moderation.server_deafened && <path d="M3 3l18 18" />}
                    </svg>
                    <span>{moderation.server_deafened ? tVoice("serverUndeafen") : tVoice("serverDeafen")}</span>
                  </button>
                )}
                {canKick && (
                  <button className="mc-btn mc-btn-default" onClick={handleKick}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    <span>{t("kick")}</span>
                  </button>
                )}
                {canBan && (
                  <button className="mc-btn mc-btn-ban" onClick={handleBan}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                    </svg>
                    <span>{t("ban")}</span>
                  </button>
                )}
                {!phone && canManageRoles && (
                  <button
                    className="mc-btn mc-btn-roles-full"
                    onClick={() => setShowRoleEditor(true)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
                    </svg>
                    <span>{t("editRoles")}</span>
                  </button>
                )}
              </div>
            </>
          )}

          {/* Log out — last, behind its own divider, so it is never adjacent to the status
              rows people tap all the time. Confirmed before it runs. */}
          {isMe && (
            <>
              <div className="mc-divider" />
              <div className="mc-actions">
                <button
                  className="mc-btn mc-btn-danger"
                  style={{ gridColumn: "1/-1" }}
                  onClick={() => void logout()}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  <span>{tSettings("logOut")}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

  );

  const editingRoles = showRoleEditor && resolvedMember;
  return createPortal(
    <>
      {phone ? (
        !editingRoles && <MobileBottomSheet isOpen expanded onClose={dismiss} onBack={detail ? showProfile : dismiss}>{card}</MobileBottomSheet>
      ) : (
        <>
          <div className="member-card-backdrop" onClick={dismiss} />
          {card}
        </>
      )}

      {editingRoles && (
        <RoleEditorPopup
          member={editingRoles}
          position={{ top: position.top + 100, left: position.left }}
          onClose={() => setShowRoleEditor(false)}
        />
      )}

      {showBadgeAssign && (
        <BadgeAssignModal
          member={resolvedMember ?? { id: userId, username, display_name: displayName, avatar_url: avatarUrl, custom_status: customStatus, created_at: createdAt, status: "online", roles: [], effective_permissions: 0 } as MemberWithRoles}
          onClose={() => setShowBadgeAssign(false)}
        />
      )}

      {showBlockConfirm && (
        <BlockConfirmDialog
          username={displayName ?? username}
          onClose={() => setShowBlockConfirm(false)}
          onConfirm={async (alsoReport) => {
            // Block first; the report is optional and must not undo or delay the block.
            // The dialog stays mounted until the request resolves so childModalOpenRef keeps
            // the card open — otherwise an outside click would unmount the report modal's host.
            const ok = await blockUser(userId);
            setShowBlockConfirm(false);
            if (ok && alsoReport) setShowReport(true);
          }}
        />
      )}

      {showReport && (
        <ReportModal
          userId={userId}
          username={displayName ?? username}
          onClose={() => setShowReport(false)}
        />
      )}
    </>,
    document.body
  );
}

export default MemberCard;
