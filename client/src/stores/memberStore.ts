/**
 * Member Store — Per-server member list + presence state management.
 * Members are cached per server: `membersByServer[serverId] -> MemberWithRoles[]`.
 * Online user IDs are global (presence is cross-server).
 */

import { create } from "zustand";
import * as memberApi from "../api/members";
import { useServerStore } from "./serverStore";
import { useAuthStore } from "./authStore";
import { useChannelStore } from "./channelStore";
import { useVoiceModerationStore } from "./voiceModerationStore";
import type { MemberWithRoles, UserStatus, Role, MutationResult } from "../types";

type MemberState = {
  membersByServer: Record<string, MemberWithRoles[]>;
  onlineUserIds: Set<string>;
  loadingServers: Set<string>;
  requests: Record<string, symbol>;

  // ─── Selectors ───
  /** Get members for a specific server (returns stable empty array if not loaded) */
  getMembersForServer: (serverId: string) => MemberWithRoles[];
  isLoading: boolean;

  // ─── Actions ───
  fetchMembers: (serverId?: string) => Promise<void>;

  // ─── WS Event Handlers (all require serverId) ───
  handleReady: (onlineUserIds: string[]) => void;
  handlePresenceUpdate: (userId: string, status: UserStatus) => void;
  handleMemberJoin: (serverId: string, member: MemberWithRoles) => void;
  handleMemberLeave: (serverId: string, userId: string) => void;
  handleMemberUpdate: (serverId: string, member: MemberWithRoles) => void;
  // ─── Mutations ───
  // The member list updates on the acting client instead of waiting for the WS echo. Each applies
  // its result through the same handler the echo uses, so the two paths cannot drift.
  //
  // These return the server's message rather than a bare boolean, unlike channelStore's: moderation
  // refusals are specific and worth showing ("cannot kick a member with a higher role"), and
  // MembersSettings already surfaced them.
  modifyMemberRoles: (userId: string, roleIds: string[]) => Promise<MutationResult>;
  kickMember: (userId: string) => Promise<MutationResult>;
  banMember: (userId: string, reason: string) => Promise<MutationResult>;

  handleRoleCreate: (serverId: string, role: Role) => void;
  handleRoleUpdate: (serverId: string, role: Role) => void;
  handleRoleDelete: (serverId: string, roleId: string) => void;
  handleRolesReorder: (serverId: string, roles: Role[]) => void;
  /** Remove cache for a specific server (e.g. on leave/delete) */
  clearServer: (serverId: string) => void;
};

/** Stable empty ref for selectors */
const EMPTY_MEMBERS: MemberWithRoles[] = [];

export const useMemberStore = create<MemberState>((set, get) => ({
  membersByServer: {},
  onlineUserIds: new Set<string>(),
  loadingServers: new Set(),
  requests: {},

  // ─── Selectors ───

  isLoading: false,

  getMembersForServer: (serverId) => {
    return get().membersByServer[serverId] ?? EMPTY_MEMBERS;
  },

  fetchMembers: async (explicitServerId?) => {
    const serverId = explicitServerId ?? useServerStore.getState().activeServerId;
    if (!serverId) return;
    if (get().loadingServers.has(serverId)) return;

    const request = Symbol();
    set((state) => ({
      loadingServers: new Set([...state.loadingServers, serverId]),
      requests: { ...state.requests, [serverId]: request },
    }));

    const res = await memberApi.getMembers(serverId);

    if (get().requests[serverId] !== request) return;

    if (res.data) {
      set((state) => {
        // Merge member statuses into onlineUserIds
        const merged = new Set(state.onlineUserIds);
        for (const m of res.data!) {
          if (m.status && m.status !== "offline") {
            merged.add(m.id);
          }
        }
        const newLoading = new Set(state.loadingServers);
        newLoading.delete(serverId);
        return {
          membersByServer: { ...state.membersByServer, [serverId]: res.data! },
          onlineUserIds: merged,
          loadingServers: newLoading,
        };
      });
      // Server mute / deafen are member state the lists and the voice UI show, fetched with the members.
      void useVoiceModerationStore.getState().fetchServer(serverId);
    } else {
      set((state) => {
        const newLoading = new Set(state.loadingServers);
        newLoading.delete(serverId);
        return { loadingServers: newLoading };
      });
    }
  },

  // ─── WS Event Handlers ───

  handleReady: (onlineUserIds) => {
    set({ onlineUserIds: new Set(onlineUserIds) });
    // Fetch members for active server on ready
    const serverId = useServerStore.getState().activeServerId;
    if (serverId) useMemberStore.getState().fetchMembers(serverId);
  },

  handlePresenceUpdate: (userId, status) => {
    set((state) => {
      const newOnline = new Set(state.onlineUserIds);
      if (status === "offline") {
        newOnline.delete(userId);
      } else {
        newOnline.add(userId);
      }

      // Update status across all cached servers
      const updated: Record<string, MemberWithRoles[]> = {};
      let changed = false;
      for (const [sid, members] of Object.entries(state.membersByServer)) {
        const idx = members.findIndex((m) => m.id === userId);
        if (idx >= 0) {
          changed = true;
          updated[sid] = members.map((m) =>
            m.id === userId ? { ...m, status } : m
          );
        }
      }

      return {
        onlineUserIds: newOnline,
        membersByServer: changed
          ? { ...state.membersByServer, ...updated }
          : state.membersByServer,
      };
    });
  },

  handleMemberJoin: (serverId, member) => {
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      if (current.some((m) => m.id === member.id)) return state;
      // The payload carries the joiner's live status, but online/offline grouping is driven by
      // onlineUserIds — add them so they don't show offline until the next member refetch.
      const onlineUserIds = new Set(state.onlineUserIds);
      if (member.status && member.status !== "offline") {
        onlineUserIds.add(member.id);
      }
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: [...current, member],
        },
        onlineUserIds,
      };
    });
  },

  handleMemberLeave: (serverId, userId) => {
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      const newOnline = new Set(state.onlineUserIds);
      newOnline.delete(userId);
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: current.filter((m) => m.id !== userId),
        },
        onlineUserIds: newOnline,
      };
    });
  },

  handleMemberUpdate: (serverId, updated) => {
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: current.map((m) => {
            if (m.id !== updated.id) return m;
            // Profile update (BroadcastToAll) sends empty roles since it's server-agnostic.
            // Preserve existing roles/permissions in that case.
            const hasRoles = updated.roles && updated.roles.length > 0;
            return {
              ...m,
              ...updated,
              roles: hasRoles ? updated.roles : m.roles,
              effective_permissions: hasRoles
                ? updated.effective_permissions
                : m.effective_permissions,
            };
          }),
        },
      };
    });
  },

  // ─── Mutations ───

  modifyMemberRoles: async (userId, roleIds) => {
    const serverId = useServerStore.getState().activeServerId;
    if (!serverId) return { ok: false };

    const res = await memberApi.modifyMemberRoles(serverId, userId, roleIds);
    if (!res.success || !res.data) return { ok: false, error: res.error };

    get().handleMemberUpdate(serverId, res.data);

    // Changing your OWN roles changes which channels you can see. The member_update handler does
    // this too, but it cannot be folded into handleMemberUpdate: a profile update calls that once
    // per cached server, and the refetch must fire once.
    if (userId === useAuthStore.getState().user?.id) {
      useChannelStore.getState().fetchChannels();
    }
    return { ok: true };
  },

  kickMember: async (userId) => {
    const serverId = useServerStore.getState().activeServerId;
    if (!serverId) return { ok: false };

    const res = await memberApi.kickMember(serverId, userId);
    if (!res.success) return { ok: false, error: res.error };

    get().handleMemberLeave(serverId, userId);
    return { ok: true };
  },

  banMember: async (userId, reason) => {
    const serverId = useServerStore.getState().activeServerId;
    if (!serverId) return { ok: false };

    const res = await memberApi.banMember(serverId, userId, reason);
    if (!res.success) return { ok: false, error: res.error };

    // A ban removes them from the server too — the server emits member_leave, not a ban event.
    get().handleMemberLeave(serverId, userId);
    return { ok: true };
  },

  handleRoleCreate: () => {
    // Handled by roleStore — member role assignment comes via member_update
  },

  handleRoleUpdate: (serverId, role) => {
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: current.map((m) => {
            const updatedRoles = m.roles.map((r) => (r.id === role.id ? role : r));
            const effectivePerms = updatedRoles.reduce(
              (acc, r) => acc | r.permissions,
              0
            );
            return { ...m, roles: updatedRoles, effective_permissions: effectivePerms };
          }),
        },
      };
    });
  },

  handleRoleDelete: (serverId, roleId) => {
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: current.map((m) => {
            const filteredRoles = m.roles.filter((r) => r.id !== roleId);
            const effectivePerms = filteredRoles.reduce(
              (acc, r) => acc | r.permissions,
              0
            );
            return { ...m, roles: filteredRoles, effective_permissions: effectivePerms };
          }),
        },
      };
    });
  },

  handleRolesReorder: (serverId, roles) => {
    const roleMap = new Map(roles.map((r) => [r.id, r]));
    set((state) => {
      const current = state.membersByServer[serverId];
      if (!current) return state;
      return {
        membersByServer: {
          ...state.membersByServer,
          [serverId]: current.map((m) => ({
            ...m,
            roles: m.roles.map((r) => roleMap.get(r.id) ?? r),
          })),
        },
      };
    });
  },

  clearServer: (serverId) => {
    set((state) => {
      const requests = { ...state.requests };
      const loadingServers = new Set(state.loadingServers);
      delete requests[serverId];
      loadingServers.delete(serverId);
      const rest = { ...state.membersByServer };
      delete rest[serverId];
      return { membersByServer: rest, requests, loadingServers };
    });
    useVoiceModerationStore.getState().clearServer(serverId);
  },
}));

/**
 * Derived selector: members for the currently active server.
 * Use this in components that always show active server data.
 */
export function useActiveMembers(): MemberWithRoles[] {
  const serverId = useServerStore((s) => s.activeServerId);
  const membersByServer = useMemberStore((s) => s.membersByServer);
  if (!serverId) return EMPTY_MEMBERS;
  return membersByServer[serverId] ?? EMPTY_MEMBERS;
}

/**
 * Derived selector: members for a specific server (falls back to active).
 * Use this in components that may show cross-server data (e.g. tabs).
 */
export function useMembersForServer(serverId?: string): MemberWithRoles[] {
  const activeServerId = useServerStore((s) => s.activeServerId);
  const membersByServer = useMemberStore((s) => s.membersByServer);
  const id = serverId ?? activeServerId;
  if (!id) return EMPTY_MEMBERS;
  return membersByServer[id] ?? EMPTY_MEMBERS;
}
