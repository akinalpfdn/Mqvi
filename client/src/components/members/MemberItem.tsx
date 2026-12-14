/** MemberItem — Single member row in the member list with context menu and profile card. */

import { useState, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import Avatar from "../shared/Avatar";
import PhoneActionSheet from "../shared/PhoneActionSheet";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import ContextMenu from "../shared/ContextMenu";
import { useContextMenu } from "../../hooks/useContextMenu";
import type { ContextMenuItem } from "../../hooks/useContextMenu";
import { useToastStore } from "../../stores/toastStore";
import { copyToClipboard } from "../../utils/constants";
import { useAuthStore } from "../../stores/authStore";
import { useActiveMembers, useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import { useVoiceModeration, useVoiceModerationStore } from "../../stores/voiceModerationStore";
import ServerModerationIcons from "../shared/ServerModerationIcons";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import { useFriendStore } from "../../stores/friendStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useConfirm } from "../../hooks/useConfirm";
import { hasPermission, Permissions } from "../../utils/permissions";
import type { MemberWithRoles } from "../../types";
import MemberCard from "./MemberCard";
import RoleEditorPopup from "./RoleEditorPopup";
import BadgeAssignModal from "./BadgeAssignModal";

/** The user ID that can assign badges to other users. */
const BADGE_ADMIN_USER_ID = "95a8b295072f98a5";

type MemberItemProps = {
  phone?: boolean;
  member: MemberWithRoles;
  isOnline: boolean;
};

function getHighestRole(member: MemberWithRoles) {
  if (member.roles.length === 0) return null;
  return member.roles.reduce((highest, role) =>
    role.position > highest.position ? role : highest
  );
}

function getRoleType(member: MemberWithRoles): "admin" | "mod" | null {
  const highest = getHighestRole(member);
  if (!highest) return null;

  const name = highest.name.toLowerCase();
  if (name.includes("admin") || name.includes("owner")) return "admin";
  if (name.includes("mod")) return "mod";
  return null;
}

function getStatusClass(status: string): string {
  switch (status) {
    case "online":
      return "status-on";
    case "idle":
      return "status-idle";
    case "dnd":
      return "status-dnd";
    default:
      return "status-off";
  }
}

function MemberItem({ member, isOnline, phone }: MemberItemProps) {
  const hold = useLongPressContextMenu();
  const { t } = useTranslation("common");
  const { t: tVoice } = useTranslation("voice");
  const { menuState, openMenu, closeMenu } = useContextMenu();
  const activeServerId = useServerStore((s) => s.activeServerId);
  const moderation = useVoiceModeration(activeServerId, member.id);
  const confirm = useConfirm();
  const currentUser = useAuthStore((s) => s.user);
  const members = useActiveMembers();
  const [menuPermissions, setMenuPermissions] = useState(0);
  if (phone && menuState.isOpen && menuPermissions !==
      (members.find((m) => m.id === currentUser?.id)?.effective_permissions ?? 0)) {
    closeMenu();
  }
  const friends = useFriendStore((s) => s.friends);
  const incoming = useFriendStore((s) => s.incoming);
  const outgoing = useFriendStore((s) => s.outgoing);

  const [showCard, setShowCard] = useState(false);
  const [cardPos, setCardPos] = useState({ top: 0, left: 0 });
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [roleEditorPos, setRoleEditorPos] = useState({ top: 0, left: 0 });
  const [showBadgeAssign, setShowBadgeAssign] = useState(false);
  const itemRef = useRef<HTMLDivElement>(null);
  const highestRole = getHighestRole(member);
  const roleType = getRoleType(member);

  const nameColor = phone ? undefined : highestRole?.color || undefined;
  const displayName = member.display_name ?? member.username;

  /** Right-click context menu */
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const isSelf = currentUser?.id === member.id;
      const currentMember = members.find((m) => m.id === currentUser?.id);
      const myPerms = currentMember?.effective_permissions ?? 0;
      const canKick = hasPermission(myPerms, Permissions.KickMembers);
      const canBan = hasPermission(myPerms, Permissions.BanMembers);
      const canManageRoles = hasPermission(myPerms, Permissions.ManageRoles);
      // Role permission, not a channel's: the flags hold in the whole server (the server also checks
      // the role hierarchy). Nobody lifts a mute set on them, except the owner, whom nobody else may.
      const isOwner = currentMember?.roles.some((r) => r.is_owner) ?? false;
      const canServerMute = hasPermission(myPerms, Permissions.MuteMembers) && (!isSelf || (isOwner && moderation.server_muted));
      const canServerDeafen = hasPermission(myPerms, Permissions.DeafenMembers) && (!isSelf || (isOwner && moderation.server_deafened));

      const items: ContextMenuItem[] = [];

      // ─── Send Message (DM) ───
      if (!isSelf) {
        items.push({
          label: t("sendMessage"),
          onClick: async () => {
            const channelId = await useDMStore.getState().createOrGetChannel(member.id);
            if (channelId) {
              useDMStore.getState().selectDM(channelId);
              useUIStore.getState().openTab(channelId, "dm", member.display_name ?? member.username);
            }
          },
        });
      }

      // ─── Call (P2P audio) ───
      if (!isSelf) {
        items.push({
          label: t("call"),
          onClick: async () => {
            const channelId = await useDMStore.getState().createOrGetChannel(member.id);
            if (channelId) {
              useDMStore.getState().selectDM(channelId);
              useUIStore.getState().openTab(channelId, "dm", member.display_name ?? member.username);
            }
            useP2PCallStore.getState().initiateCall(member.id, "voice");
          },
        });
      }

      // ─── Friend action (dynamic based on current state) ───
      if (!isSelf) {
        const isFriend = friends.some((f) => f.user_id === member.id);
        const outReq = outgoing.find((r) => r.user_id === member.id);
        const inReq = incoming.find((r) => r.user_id === member.id);

        if (isFriend) {
          items.push({
            label: t("removeFriend"),
            onClick: async () => {
              const ok = await confirm({
                message: t("confirmRemoveFriend", { username: member.username }),
                confirmLabel: t("removeFriend"),
                danger: true,
              });
              if (ok) await useFriendStore.getState().removeFriend(member.id);
            },
            danger: true,
          });
        } else if (outReq) {
          items.push({
            label: t("cancelRequest"),
            onClick: async () => {
              await useFriendStore.getState().declineRequest(outReq.id);
            },
          });
        } else if (inReq) {
          items.push({
            label: t("acceptRequest"),
            onClick: async () => {
              await useFriendStore.getState().acceptRequest(inReq.id);
            },
          });
        } else {
          items.push({
            label: t("addFriend"),
            onClick: async () => {
              await useFriendStore.getState().sendRequest(member.username);
            },
          });
        }
      }

      // ─── Copy ID ───
      items.push({
        label: "Copy ID",
        onClick: () => copyToClipboard(member.id).catch(() => useToastStore.getState().addToast("error", t("servers:inviteCopyFailed"))),
        separator: !isSelf,
      });

      // ─── Assign Badge (badge admin only, including self) ───
      if (currentUser?.id === BADGE_ADMIN_USER_ID) {
        items.push({
          label: t("assignBadge"),
          onClick: () => setShowBadgeAssign(true),
        });
      }

      // ─── Edit Roles ───
      if (canManageRoles && !isSelf) {
        items.push({
          label: t("editRoles"),
          onClick: () => {
            setRoleEditorPos({ top: e.clientY, left: e.clientX });
            setShowRoleEditor(true);
          },
          separator: true,
        });
      }

      // ─── Server mute / deafen ───
      if (activeServerId && canServerMute) {
        items.push({
          label: moderation.server_muted ? tVoice("serverUnmute") : tVoice("serverMute"),
          onClick: () => {
            void useVoiceModerationStore.getState().setModeration(activeServerId, member.id, { server_muted: !moderation.server_muted });
          },
          danger: !moderation.server_muted,
          separator: !canManageRoles,
        });
      }
      if (activeServerId && canServerDeafen) {
        items.push({
          label: moderation.server_deafened ? tVoice("serverUndeafen") : tVoice("serverDeafen"),
          onClick: () => {
            void useVoiceModerationStore.getState().setModeration(activeServerId, member.id, { server_deafened: !moderation.server_deafened });
          },
          danger: !moderation.server_deafened,
          separator: !canManageRoles && !canServerMute,
        });
      }

      // ─── Kick ───
      if (canKick && !isSelf) {
        items.push({
          label: t("kick"),
          onClick: async () => {
            const ok = await confirm({
              message: t("confirmKick", { username: member.username }),
              confirmLabel: t("kick"),
              danger: true,
            });
            if (ok && useServerStore.getState().activeServerId === activeServerId) {
              await useMemberStore.getState().kickMember(member.id);
            }
          },
          danger: true,
          separator: !canManageRoles && !canServerMute && !canServerDeafen,
        });
      }

      // ─── Ban ───
      if (canBan && !isSelf) {
        items.push({
          label: t("ban"),
          onClick: async () => {
            const ok = await confirm({
              message: t("confirmBan", { username: member.username }),
              confirmLabel: t("ban"),
              danger: true,
            });
            if (ok && useServerStore.getState().activeServerId === activeServerId) {
              await useMemberStore.getState().banMember(member.id, "");
            }
          },
          danger: true,
        });
      }

      if (items.length) {
        if (phone) setMenuPermissions(myPerms);
        openMenu(e, items);
      }
    },
    [currentUser, member, members, friends, incoming, outgoing, openMenu, confirm, t, tVoice, activeServerId, moderation, phone]
  );

  const handleClick = useCallback(() => {
    if (showCard) {
      setShowCard(false);
      return;
    }

    if (itemRef.current) {
      const rect = itemRef.current.getBoundingClientRect();
      const cardWidth = 340;
      const gap = 8;

      let top = rect.top;
      const cardEstimatedHeight = 350;
      if (top + cardEstimatedHeight > window.innerHeight) {
        top = window.innerHeight - cardEstimatedHeight - 16;
      }
      if (top < 8) top = 8;

      setCardPos({
        top,
        left: rect.left - cardWidth - gap,
      });
    }

    setShowCard(true);
  }, [showCard]);

  return (
    <>
      <div
        ref={itemRef}
        {...(phone ? hold : {})}
        role={phone ? "button" : undefined}
        tabIndex={phone ? 0 : undefined}
        onKeyDown={phone ? (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleClick(); }
        } : undefined}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        className={`member${!isOnline ? " offline" : ""}`}
      >
        {/* Avatar + status dot */}
        <div className="member-av-wrap">
          <Avatar
            name={member.username}
            role={roleType}
            avatarUrl={member.avatar_url ?? undefined}
            size={phone ? 40 : 32}
          />
          <span className={`member-status ${getStatusClass(member.status)}`} />
        </div>

        {/* Name + Activity */}
        <div className="member-info">
          <span
            className="member-name"
            style={nameColor ? { color: nameColor } : undefined}
          >
            {displayName}
          </span>

          {member.custom_status && (
            <span className="member-activity">
              {member.custom_status}
            </span>
          )}
        </div>

        {(moderation.server_muted || moderation.server_deafened) && (
          <span className="ch-tree-vu-icons">
            <ServerModerationIcons isServerMuted={moderation.server_muted} isServerDeafened={moderation.server_deafened} />
          </span>
        )}
      </div>

      {/* Context Menu */}
      {phone
        ? menuState.isOpen && <PhoneActionSheet title={displayName} items={menuState.items} onClose={closeMenu} />
        : <ContextMenu state={menuState} onClose={closeMenu} />}

      {/* MemberCard (portal) */}
      {showCard &&
        createPortal(
          <MemberCard
            member={member}
            source={itemRef}
            position={cardPos}
            onClose={() => setShowCard(false)}
          />,
          document.body
        )}

      {/* RoleEditorPopup */}
      {showRoleEditor && (
        <RoleEditorPopup
          member={member}
          position={roleEditorPos}
          onClose={() => setShowRoleEditor(false)}
        />
      )}

      {/* Badge Assign Modal (placeholder) */}
      {showBadgeAssign && (
        <BadgeAssignModal
          member={member}
          onClose={() => setShowBadgeAssign(false)}
        />
      )}
    </>
  );
}

export default MemberItem;
