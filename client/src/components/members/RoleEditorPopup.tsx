/**
 * RoleEditorPopup — Inline role assignment popup.
 * Only roles below actor's highest position are editable (hierarchy enforcement).
 */

import { useState, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useRoleStore, useActiveRoles } from "../../stores/roleStore";
import { useAuthStore } from "../../stores/authStore";
import { useActiveMembers, useMemberStore } from "../../stores/memberStore";
import { useToastStore } from "../../stores/toastStore";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import RoleBadge from "./RoleBadge";
import { useUIStore } from "../../stores/uiStore";
import { useServerStore } from "../../stores/serverStore";
import { hasPermission, Permissions } from "../../utils/permissions";
import type { MemberWithRoles } from "../../types";

type RoleEditorPopupProps = {
  member: MemberWithRoles;
  position: { top: number; left: number };
  onClose: () => void;
};

function RoleEditorPopup({ member, position, onClose }: RoleEditorPopupProps) {
  const { t } = useTranslation("common");
  const addToast = useToastStore((s) => s.addToast);
  const phone = useUIStore((s) => s.singleConversation);
  const serverId = useServerStore((s) => s.activeServerId);
  const [openedOn] = useState(serverId);
  const roles = useActiveRoles();
  const fetchRoles = useRoleStore((s) => s.fetchRoles);
  const modifyMemberRoles = useMemberStore((s) => s.modifyMemberRoles);
  const currentUser = useAuthStore((s) => s.user);
  const members = useActiveMembers();
  const popupRef = useRef<HTMLDivElement>(null);

  // Fetch roles on mount (roleStore may be empty outside Settings)
  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  // Member's current role IDs
  const [editRoleIds, setEditRoleIds] = useState<string[]>(() =>
    member.roles.map((r) => r.id)
  );
  const [isSaving, setIsSaving] = useState(false);

  // Actor's highest role position (for hierarchy check)
  const actorMaxPos = useMemo(() => {
    const me = members.find((m) => m.id === currentUser?.id);
    if (!me || me.roles.length === 0) return 0;
    return Math.max(...me.roles.map((r) => r.position));
  }, [members, currentUser]);

  // Has changes?
  const originalRoleIds = useMemo(
    () => new Set(member.roles.map((r) => r.id)),
    [member.roles]
  );
  const hasChanges = useMemo(() => {
    const currentSet = new Set(editRoleIds);
    if (currentSet.size !== originalRoleIds.size) return true;
    for (const id of editRoleIds) {
      if (!originalRoleIds.has(id)) return true;
    }
    return false;
  }, [editRoleIds, originalRoleIds]);

  // Editable roles — excludes owner/default, only below actor's position
  const editableRoles = useMemo(
    () =>
      roles
        .filter((r) => r.id !== "owner" && !r.is_owner && !r.is_default && r.position < actorMaxPos)
        .sort((a, b) => b.position - a.position),
    [roles, actorMaxPos]
  );

  const allowed = openedOn && serverId === openedOn && hasPermission(
    members.find((m) => m.id === currentUser?.id)?.effective_permissions ?? 0, Permissions.ManageRoles
  );
  useEffect(() => {
    if (phone && !allowed) onClose();
  }, [phone, allowed, onClose]);

  // Close on outside click
  useEffect(() => {
    if (phone) return;

    function handleClick(e: MouseEvent) {
      if (popupRef.current && !popupRef.current.contains(e.target as Node)) {
        onClose();
      }
    }

    const frameId = requestAnimationFrame(() => {
      document.addEventListener("mousedown", handleClick);
    });

    return () => {
      cancelAnimationFrame(frameId);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [onClose, phone]);

  // Close on Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function handleToggle(roleId: string) {
    setEditRoleIds((prev) =>
      prev.includes(roleId)
        ? prev.filter((id) => id !== roleId)
        : [...prev, roleId]
    );
  }

  async function handleSave() {
    if (!hasChanges || isSaving || (phone && !allowed)) return;
    setIsSaving(true);

    const res = await modifyMemberRoles(member.id, editRoleIds).catch(() => ({ ok: false }));
    if (!popupRef.current) return;
    if (res.ok) {
      addToast("success", t("success"));
      onClose();
    } else {
      addToast("error", t("somethingWentWrong"));
    }

    setIsSaving(false);
  }

  // Clamp popup position to viewport
  const adjustedPos = useMemo(() => {
    const popupWidth = 240;
    const popupHeight = Math.min(editableRoles.length * 40 + 100, 360);
    let { top, left } = position;

    if (left + popupWidth > window.innerWidth - 8) {
      left = window.innerWidth - popupWidth - 8;
    }
    if (left < 8) left = 8;

    if (top + popupHeight > window.innerHeight - 8) {
      top = window.innerHeight - popupHeight - 8;
    }
    if (top < 8) top = 8;

    return { top, left };
  }, [position, editableRoles.length]);

  const content = (
    <>
      <div className="role-editor-title">{t("editRoles")}</div>

      <div className="role-editor-list">
        {editableRoles.length === 0 && (
          <div className="role-editor-empty">{t("noRoles")}</div>
        )}
        {editableRoles.map((role) => (
          <label key={role.id} className="role-editor-item">
            <input
              type="checkbox"
              disabled={isSaving}
              checked={editRoleIds.includes(role.id)}
              onChange={() => handleToggle(role.id)}
            />
            <RoleBadge role={role} />
          </label>
        ))}
      </div>

      <div className="role-editor-actions">
        <button
          className="role-editor-save"
          onClick={handleSave}
          disabled={!hasChanges || isSaving}
        >
          {isSaving ? t("loading") : t("save")}
        </button>
      </div>
    </>
  );

  if (phone) {
    return allowed ? (
      <MobileBottomSheet isOpen expanded onClose={onClose}>
        <div ref={popupRef} className="phone-role-editor" role="dialog" aria-label={t("editRoles")}>
          {content}
        </div>
      </MobileBottomSheet>
    ) : null;
  }

  return createPortal(
    <div
      ref={popupRef}
      className="role-editor-popup"
      style={{ top: adjustedPos.top, left: adjustedPos.left }}
    >
      {content}
    </div>,
    document.body
  );
}

export default RoleEditorPopup;
