/**
 * MemberList — Right panel: online/offline users grouped by highest role.
 */

import { memo, useState, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useMemberStore, useActiveMembers } from "../../stores/memberStore";
import { useUIStore } from "../../stores/uiStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useServerStore } from "../../stores/serverStore";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useIsMobile } from "../../hooks/useMediaQuery";
import { usePanelSpring } from "./usePanelSpring";
import { useResizeHandle } from "../../hooks/useResizeHandle";
import { resolveAssetUrl } from "../../utils/constants";
import MemberItem from "../members/MemberItem";
import FriendsVoiceList from "./FriendsVoiceList";
import { MemberSkeleton } from "../shared/Skeleton";
import { InboxSearch } from "./MobileInbox";
import { searchKey } from "../../utils/mobileSearch";
import { IconMembers } from "../shared/Icons";
import type { MemberWithRoles, Role } from "../../types";

/** Member panel width bounds (px) */
const MEMBERS_MIN = 160;
const MEMBERS_MAX = 360;
const MEMBERS_DEFAULT = 240;

/** localStorage key for collapsed section IDs */
const COLLAPSED_KEY = "mqvi_members_collapsed";

function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set(["offline"]); // offline collapsed by default
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set(["offline"]);
  }
}

function saveCollapsed(collapsed: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch { /* localStorage full */ }
}

/** Returns the member's highest-position role (used for grouping). */
function getHighestRole(member: MemberWithRoles): Role | null {
  if (member.roles.length === 0) return null;
  return member.roles.reduce((highest, role) =>
    role.position > highest.position ? role : highest
  );
}

/** Members sharing the same highest role. */
type RoleGroup = {
  role: Role;
  members: MemberWithRoles[];
};

/** Groups members by highest role, sorted by role position DESC. */
function groupByHighestRole(members: MemberWithRoles[]): RoleGroup[] {
  const groups = new Map<string, RoleGroup>();

  for (const member of members) {
    const highest = getHighestRole(member);
    if (!highest) continue;

    const existing = groups.get(highest.id);
    if (existing) {
      existing.members.push(member);
    } else {
      groups.set(highest.id, { role: highest, members: [member] });
    }
  }

  // Sort groups by position DESC, members within each group by username
  const result = Array.from(groups.values()).sort(
    (a, b) => b.role.position - a.role.position
  );

  for (const group of result) {
    group.members.sort((a, b) => {
      const nameA = a.display_name ?? a.username ?? "";
      const nameB = b.display_name ?? b.username ?? "";
      return nameA.localeCompare(nameB);
    });
  }

  return result;
}

function MemberList({ phone = false }: { phone?: boolean }) {
  const { t } = useTranslation("common");
  const toggleMembers = useUIStore((s) => s.toggleMembers);
  const membersOpen = useUIStore((s) => s.membersOpen);
  const closeRightDrawer = useMobileStore((s) => s.closeRightDrawer);
  const isMobile = useIsMobile();
  const activeServer = useServerStore((s) => s.activeServer);

  // With the friends on the left, or their page focused, the panel shows friends' voice activity
  // instead of the active server's member list.
  const isFriendsPage = useUIStore((s) => {
    const panel = s.panels[s.activePanelId];
    return panel?.tabs.find((t) => t.id === panel.activeTabId)?.type === "friends";
  });
  const isFriendsView = useSidebarStore((s) => s.showsFriends) || isFriendsPage;

  const { width, handleMouseDown, isDragging } = useResizeHandle({
    initialWidth: MEMBERS_DEFAULT,
    minWidth: MEMBERS_MIN,
    maxWidth: MEMBERS_MAX,
    direction: "left",
    storageKey: "mqvi_members_width",
  });

  const desktop = !phone && !isMobile;
  const { panel: surfaceRef, compact: compactRef, playing, start } = usePanelSpring<HTMLButtonElement>("members", membersOpen, desktop && !isDragging);
  function toggle() {
    start();
    toggleMembers();
  }

  return (
    <div
      className={`members-panel${membersOpen || phone ? " open" : ""}${phone ? " phone-members" : ""}`}
      style={membersOpen ? { width } : undefined}
      data-spring={playing || undefined}
    >
      {/* FAB to re-open member list when collapsed */}
      {desktop && (!membersOpen || playing) && (
        <button
          className="members-fab"
          ref={compactRef}
          inert={membersOpen}
          onClick={toggle}
          title={t("members")}
        >
          <IconMembers width={16} height={16} />
        </button>
      )}
      {/* Resize handle — left edge, only when open */}
      {!phone && membersOpen && (
        <div
          className={`resize-handle resize-handle-v${isDragging ? " active" : ""}`}
          onMouseDown={handleMouseDown}
        />
      )}
      <div className="members-inner app-panel" style={{ width }} ref={surfaceRef} inert={desktop && !membersOpen}>
        {/* ─── Header ─── */}
        <div className="members-header">
          <div className="members-header-left">
            {!isFriendsView && (activeServer?.icon_url ? (
              <img
                src={resolveAssetUrl(activeServer.icon_url)}
                alt={activeServer.name}
                className="members-header-icon"
              />
            ) : activeServer ? (
              <span className="members-header-icon-fallback">
                {activeServer.name.charAt(0).toUpperCase()}
              </span>
            ) : null)}
            <h3>{isFriendsView ? t("activeNow") : t("members")}</h3>
          </div>
          <button aria-label={t("close")} onClick={desktop ? toggle : closeRightDrawer}>✕</button>
        </div>

        <MemberDirectory phone={phone} isFriendsView={isFriendsView} />
      </div>
    </div>
  );
}

// Panel motion and resize only affect the shell. The directory still subscribes
// to roster, presence, search and section changes while the panel is hidden.
const MemberDirectory = memo(function MemberDirectory({
  phone, isFriendsView,
}: { phone: boolean; isFriendsView: boolean }) {
  const { t } = useTranslation("common");
  const roster = useActiveMembers();
  const serverId = useServerStore((s) => s.activeServerId);
  const isLoading = useMemberStore((s) => phone && serverId ? s.loadingServers.has(serverId) : s.isLoading);
  const unavailable = useMemberStore((s) => phone && !!serverId && !s.membersByServer[serverId]);
  const [search, setSearch] = useState("");
  const filter = searchKey(search);
  const members = filter ? roster.filter((m) =>
    searchKey(m.display_name ?? "").includes(filter) || searchKey(m.username).includes(filter)) : roster;
  const onlineUserIds = useMemberStore((s) => s.onlineUserIds);

  // Collapsible sections — persisted in localStorage
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      saveCollapsed(next);
      return next;
    });
  }, []);

  // Split members into online/offline
  const onlineMembers = members.filter((m) => onlineUserIds.has(m.id));
  const offlineMembers = members.filter((m) => !onlineUserIds.has(m.id));

  // Group online members by role
  const onlineGroups = groupByHighestRole(onlineMembers);

  // Online members with no roles (ungrouped)
  const ungroupedOnline = onlineMembers.filter(
    (m) => m.roles.length === 0
  );

  // Offline members sorted by name (no grouping)
  const sortedOffline = [...offlineMembers].sort((a, b) => {
    const nameA = a.display_name ?? a.username ?? "";
    const nameB = b.display_name ?? b.username ?? "";
    return nameA.localeCompare(nameB);
  });

  // Searching reveals matching offline and collapsed groups without persisting a toggle.
  const isCollapsedGroup = (id: string) => !filter && collapsed.has(id);

  return (
    <>
      {phone && <InboxSearch label={t("channels:searchMembers")} query={search} onChange={setSearch} />}
      {/* ─── Member List (or friends' voice activity) ─── */}
      <div className="members-list">
        {isFriendsView ? (
          <FriendsVoiceList />
        ) : (
          <>
            {/* Skeleton while loading */}
            {isLoading && members.length === 0 && (
              <MemberSkeleton count={8} />
            )}

            {phone && !isLoading && !members.length && (
              unavailable && serverId
                ? <button className="phone-server-retry" onClick={() => useMemberStore.getState().fetchMembers(serverId)}>{t("channels:retryMembers")}</button>
                : <div role="status" className="phone-server-empty">{t("noResults")}</div>
            )}

            {/* Online — grouped by role */}
            {onlineGroups.map((group) => {
              const sectionId = `role-${group.role.id}`;
              const isCollapsed = isCollapsedGroup(sectionId);
              return (
                <div key={group.role.id}>
                  <button
                    className="member-label member-label-toggle"
                    disabled={!!filter} aria-expanded={!isCollapsed}
                    onClick={() => toggleSection(sectionId)}
                  >
                    <svg className={`member-label-chevron${isCollapsed ? " collapsed" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                    <span><span lang="">{group.role.name}</span> — {group.members.length}</span>
                  </button>
                  {!isCollapsed && group.members.map((member) => (
                    <MemberItem phone={phone}
                      key={member.id}
                      member={member}
                      isOnline={true}
                    />
                  ))}
                </div>
              );
            })}

            {/* Ungrouped online members */}
            {ungroupedOnline.length > 0 && (
              <div>
                <button
                  className="member-label member-label-toggle"
                  disabled={!!filter} aria-expanded={!isCollapsedGroup("online")}
                  onClick={() => toggleSection("online")}
                >
                  <svg className={`member-label-chevron${isCollapsedGroup("online") ? " collapsed" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                  {t("online")} — {ungroupedOnline.length}
                </button>
                {!isCollapsedGroup("online") && ungroupedOnline.map((member) => (
                  <MemberItem phone={phone}
                    key={member.id}
                    member={member}
                    isOnline={true}
                  />
                ))}
              </div>
            )}

            {/* Offline section */}
            {sortedOffline.length > 0 && (
              <div>
                <button
                  className="member-label member-label-toggle"
                  disabled={!!filter} aria-expanded={!isCollapsedGroup("offline")}
                  onClick={() => toggleSection("offline")}
                >
                  <svg className={`member-label-chevron${isCollapsedGroup("offline") ? " collapsed" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                  {t("offline")} — {sortedOffline.length}
                </button>
                {!isCollapsedGroup("offline") && sortedOffline.map((member) => (
                  <MemberItem phone={phone}
                    key={member.id}
                    member={member}
                    isOnline={false}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
});

export default MemberList;
