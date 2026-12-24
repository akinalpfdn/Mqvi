/**
 * Server Store — Multi-server state management.
 */

import { useAuthStore } from "./authStore";
import { create } from "zustand";
import * as serversApi from "../api/servers";
import { useMemberStore } from "./memberStore";
import { useRoleStore } from "./roleStore";
import { useMobileStore } from "./mobileStore";
import { useChannelStore } from "./channelStore";
import { useReadStateStore } from "./readStateStore";
import { useE2EEStore } from "./e2eeStore";
import { useVoiceStore } from "./voiceStore";
import { announceVoiceLeave } from "./shared/voiceLeaveOutbox";
import { useUIStore } from "./uiStore";
import type { Server, ServerListItem, CreateServerRequest } from "../types";

/**
 * The fields a server settings screen may change.
 *
 * `e2ee_enabled` is deliberately not among them even though the endpoint accepts it: toggleE2EE
 * owns that field, because enabling encryption also has to prompt for a recovery password. Routing
 * it through here would turn E2EE on and skip the prompt, leaving the user with no way back into
 * their messages.
 */
type UpdateServerRequest = Omit<Parameters<typeof serversApi.updateServer>[1], "e2ee_enabled">;

/** Same shape createServer returns, so callers keep showing the server's own error text. */
type ServerMutation = { server: Server | null; error?: string };

/** Persist last active server across page reloads */
const LAST_SERVER_KEY = "mqvi_last_server";

/** For sign-out: the next account must not open on this one's last server. */
export function forgetLastServer(): void {
  localStorage.removeItem(LAST_SERVER_KEY);
}

/** Result of a join attempt: joined outright, queued for approval, or failed. */
export type JoinOutcome =
  | { status: "joined"; server: Server }
  | { status: "pending" }
  | { status: "error"; reason?: "member" | "stale" };

type OrderRequest = {
  token: symbol;
  desired: string[];
  confirmed: string[];
};

// A reorder response owns positions only. Never resurrect a departed server or
// overwrite newer names, permissions or encryption flags with a stale HTTP row.
function ordered(servers: ServerListItem[], ids: string[]) {
  const rank = new Map(ids.map((id, i) => [id, i]));
  return [...servers].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
}

function listSnapshot(servers: ServerListItem[], pending: OrderRequest | null) {
  if (!pending) return { servers };
  return {
    servers: ordered(servers, pending.desired),
    orderRequest: { ...pending, confirmed: servers.map((s) => s.id) },
  };
}

type ServerState = {
  servers: ServerListItem[];
  /** All server-scoped stores depend on this */
  activeServerId: string | null;
  activeServer: Server | null;
  detailRequest: symbol | null;
  isLoading: boolean;
  mutedServerIds: Set<string>;

  // ─── Actions ───

  setServersFromReady: (servers: ServerListItem[]) => void;
  fetchServers: () => Promise<void>;
  /** Cascade refetch is done by the caller (AppLayout) to avoid circular deps. */
  setActiveServer: (serverId: string) => void;
  fetchActiveServer: () => Promise<void>;
  createServer: (req: CreateServerRequest, activate?: boolean) => Promise<{ server: Server | null; error?: string }>;
  joinServer: (inviteCode: string, activate?: boolean) => Promise<JoinOutcome>;
  leaveServer: (serverId: string) => Promise<boolean>;
  deleteServer: (serverId: string) => Promise<boolean>;
  orderRequest: OrderRequest | null;
  reorderServers: (items: { id: string; position: number }[]) => Promise<boolean>;

  // ─── WS Event Handlers ───

  // ─── Mutations ───
  // The sidebar entry and the active-server detail update on the acting client instead of waiting
  // for the server_update echo. Each applies its result through handleServerUpdate, the same
  // handler the echo uses. Shaped like createServer, since every caller shows res.error.
  updateServer: (serverId: string, data: UpdateServerRequest) => Promise<ServerMutation>;
  uploadServerIcon: (serverId: string, file: File) => Promise<ServerMutation>;
  uploadServerBanner: (serverId: string, file: File) => Promise<ServerMutation>;

  handleServerUpdate: (server: Server) => void;
  acceptMembership: (server: Server, activate: boolean) => void;
  handleServerCreate: (server: ServerListItem) => void;
  handleServerDelete: (serverId: string) => void;

  // ─── Mute Actions ───

  setMutedServersFromReady: (ids: string[]) => void;
  muteServer: (serverId: string, duration: string) => Promise<boolean>;
  unmuteServer: (serverId: string) => Promise<boolean>;
  isServerMuted: (serverId: string) => boolean;

  // ─── E2EE Toggle ───

  /** Toggle server E2EE (owner only) */
  toggleE2EE: (serverId: string, enabled: boolean) => Promise<boolean>;
};

/**
 * Narrows a full Server to the sidebar list shape.
 *
 * Six call sites used to build this literal by hand and each one silently dropped `verified` and
 * `e2ee_enabled` — a rename or an E2EE toggle made the list entry claim the server was unencrypted.
 * Use this so a field added later cannot be forgotten in one branch.
 */
export function toServerListItem(server: Server): ServerListItem {
  return {
    id: server.id,
    name: server.name,
    icon_url: server.icon_url,
    verified: server.verified,
    e2ee_enabled: server.e2ee_enabled,
    owner_id: server.owner_id,
  };
}

/**
 * Whether a server has E2EE on — for any server the user is in, not just the active one.
 *
 * `undefined` means "not known yet", NOT "off": callers must assume encrypted or refuse to send.
 */
export function selectServerE2EE(serverId: string | null | undefined) {
  return (s: ServerState): boolean | undefined => {
    if (!serverId) return undefined;
    const source = s.activeServer?.id === serverId ? s.activeServer : s.servers.find((sv) => sv.id === serverId);
    // Checked rather than `?? false`: an older server omits the field entirely, and that is unknown.
    return typeof source?.e2ee_enabled === "boolean" ? source.e2ee_enabled : undefined;
  };
}

export const useServerStore = create<ServerState>((set, get) => ({
  servers: [],
  activeServerId: localStorage.getItem(LAST_SERVER_KEY),
  activeServer: null,
  detailRequest: null,
  isLoading: false,
  mutedServerIds: new Set<string>(),

  setServersFromReady: (servers) => {
    // A kick or deletion during a disconnect has no live server_delete event.
    const ids = new Set(servers.map((server) => server.id));
    for (const previous of get().servers) {
      if (!ids.has(previous.id)) get().handleServerDelete(previous.id);
    }
    const previousId = get().activeServerId;
    // The active detail normally wins the encryption lookup, but it predates this socket.
    const active = get().activeServer;
    const fresh = active && servers.find((server) => server.id === active.id);
    set({
      ...listSnapshot(servers, get().orderRequest),
      activeServer: active && typeof fresh?.e2ee_enabled === "boolean"
        ? { ...active, e2ee_enabled: fresh.e2ee_enabled }
        : null,
    });
    const state = get();
    if (servers.length > 0) {
      // If no active server or active not in list, select first
      const savedId = state.activeServerId;
      const exists = savedId && servers.some((s) => s.id === savedId);
      if (!exists) {
        const firstServer = servers[0];
        get().setActiveServer(firstServer.id);
      } else if (previousId && useMobileStore.getState().serverPageId === previousId) {
        void useChannelStore.getState().fetchChannels(previousId);
        void get().fetchActiveServer();
        void useRoleStore.getState().fetchRoles(previousId);
      }
    } else {
      // No servers — clear stale activeServerId and channel data
      set({ activeServerId: null, activeServer: null });
      localStorage.removeItem(LAST_SERVER_KEY);
      useChannelStore.getState().clearForServerSwitch();
    }
  },

  fetchServers: async () => {
    set({ isLoading: true });
    const res = await serversApi.getMyServers();
    if (res.success && res.data) {
      set({ ...listSnapshot(res.data, get().orderRequest), isLoading: false });
    } else {
      set({ isLoading: false });
    }
  },

  setActiveServer: (serverId) => {
    // Paint the incoming server's channels from cache synchronously (before the switch commits),
    // so a re-visited server shows instantly instead of blanking until the refetch lands.
    // readState has no cache — it still clears.
    useChannelStore.getState().switchToServer(serverId);
    useReadStateStore.getState().clearForServerSwitch();

    set({ activeServerId: serverId, activeServer: null, detailRequest: null });
    localStorage.setItem(LAST_SERVER_KEY, serverId);
  },

  fetchActiveServer: async () => {
    const serverId = get().activeServerId;
    if (!serverId) return;

    const request = Symbol();
    const before = get().servers.find((server) => server.id === serverId);
    set({ detailRequest: request });
    const res = await serversApi.getServer(serverId);
    if (get().activeServerId !== serverId || get().detailRequest !== request) return;
    if (res.success && res.data?.id === serverId) {
      const latest = get().servers.find((server) => server.id === serverId);
      if (latest !== before && latest) {
        if (typeof latest.e2ee_enabled !== "boolean") return;
        set({ activeServer: { ...res.data, e2ee_enabled: latest.e2ee_enabled } });
      } else {
        set({ activeServer: res.data });
      }
    }
  },

  createServer: async (req, activate = true) => {
    const res = await serversApi.createServer(req);
    if (res.success && res.data) {
      const server = res.data;
      get().acceptMembership(server, activate);
      return { server };
    }
    return { server: null, error: res.error };
  },

  joinServer: async (inviteCode, activate = true) => {
    const owner = useAuthStore.getState().user?.id;
    const res = await serversApi.joinServer(inviteCode).catch(() => null);
    if (owner !== useAuthStore.getState().user?.id) return { status: "error", reason: "stale" };
    if (!res?.success || !res.data) {
      return res?.error?.includes("already a member")
        ? { status: "error", reason: "member" } : { status: "error" };
    }
    // Approval-required server → a request was queued, no membership yet.
    if (res.data.pending) return { status: "pending" };
    const server = res.data.server;
    if (!server) return { status: "error" };
    get().acceptMembership(server, activate);
    return { status: "joined", server };
  },

  leaveServer: async (serverId) => {
    const res = await serversApi.leaveServer(serverId);
    if (res.success) {
      // Delegate to handleServerDelete for full cleanup (voice + server-scoped stores).
      // The matching WS server_delete event is idempotent against this call.
      get().handleServerDelete(serverId);
      return true;
    }
    return false;
  },

  deleteServer: async (serverId) => {
    const res = await serversApi.deleteServer(serverId);
    if (res.success) {
      get().handleServerDelete(serverId);
      return true;
    }
    return false;
  },

  orderRequest: null,
  reorderServers: async (items) => {
    const { servers, orderRequest } = get();
    if (orderRequest || items.length !== servers.length) return false;
    const positions = new Map(items.map((item) => [item.id, item.position]));
    if (servers.some((s) => !positions.has(s.id))) return false;
    const desired = [...items].sort((a, b) => a.position - b.position).map((s) => s.id);
    const token = Symbol();
    set({ servers: ordered(servers, desired), orderRequest: { token, desired, confirmed: servers.map((s) => s.id) } });

    const result = await serversApi.reorderServers(items).catch(() => null);
    const pending = get().orderRequest;
    if (pending?.token !== token) return false;
    let ids = result?.success ? result.data?.map((s) => s.id) ?? desired : undefined;

    // A lost reply or failed reload can follow a committed write. Read once,
    // without retrying the mutation or replacing live membership.
    const status = result?.httpStatus;
    if (!ids && (!result || status === 0 || status === 408 || (status && status >= 500))) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const check = await serversApi.getMyServers(controller.signal).catch(() => null).finally(() => clearTimeout(timeout));
      const current = get().orderRequest;
      if (current?.token !== token) return false;
      ids = current !== pending ? current.confirmed : check?.success ? check.data?.map((s) => s.id) : undefined;
    }

    const current = get().servers;
    const next = ordered(current, ids ?? pending.confirmed);
    set({ servers: next, orderRequest: null });
    if (result?.success) return true;
    if (!ids) return false;
    const expected = ordered(current, desired);
    return next.every((s, i) => s.id === expected[i].id);
  },

  // ─── WS Event Handlers ───

  // ─── Mutations ───

  updateServer: async (serverId, data) => {
    const res = await serversApi.updateServer(serverId, data);
    if (!res.success || !res.data) return { server: null, error: res.error };

    get().handleServerUpdate(res.data);
    return { server: res.data };
  },

  uploadServerIcon: async (serverId, file) => {
    const res = await serversApi.uploadServerIcon(serverId, file);
    if (!res.success || !res.data) return { server: null, error: res.error };

    get().handleServerUpdate(res.data);
    return { server: res.data };
  },

  uploadServerBanner: async (serverId, file) => {
    const res = await serversApi.uploadServerBanner(serverId, file);
    if (!res.success || !res.data) return { server: null, error: res.error };

    get().handleServerUpdate(res.data);
    return { server: res.data };
  },

  handleServerUpdate: (server) => {
    set((state) => {
      // Update sidebar list entry
      const servers = state.servers.map((s) =>
        s.id === server.id
          ? toServerListItem(server)
          : s
      );
      // Update active server detail if applicable
      const activeServer =
        state.activeServer?.id === server.id ? server : state.activeServer;
      return { servers, activeServer };
    });
  },

  // Phone admission can finish after the user dismissed the form. Register the
  // membership, but let the still-visible caller decide whether to navigate.
  acceptMembership: (server, activate) => {
    if (!activate) return get().handleServerCreate(toServerListItem(server));
    if (get().activeServerId !== server.id) useChannelStore.getState().switchToServer(server.id);
    set((state) => ({
      servers: state.servers.some((s) => s.id === server.id)
        ? state.servers : [...state.servers, toServerListItem(server)],
      activeServerId: server.id, activeServer: server, detailRequest: null,
    }));
    localStorage.setItem(LAST_SERVER_KEY, server.id);
  },

  handleServerCreate: (server) => {
    set((state) => {
      if (state.servers.some((s) => s.id === server.id)) return state;
      return { servers: [...state.servers, server] };
    });
  },

  handleServerDelete: (serverId) => {
    // Leave voice first if we were in a voice channel of this server.
    // Notify backend so other members see us drop out immediately — otherwise
    // orphan cleanup (35s grace) would leave a ghost participant in the sidebar.
    const voiceState = useVoiceStore.getState();
    if (voiceState.currentVoiceServerId === serverId && voiceState.currentVoiceChannelId) {
      announceVoiceLeave(voiceState.currentVoiceChannelId, "server_removed");
      voiceState.leaveVoiceChannel();
    }

    // Close any open tabs (text / voice / screen) that belong to this server.
    useUIStore.getState().closeTabsForServer(serverId);

    const prevActive = get().activeServerId;

    set((state) => {
      const servers = state.servers.filter((s) => s.id !== serverId);
      let activeServerId = state.activeServerId;
      if (activeServerId === serverId) {
        activeServerId = servers[0]?.id ?? null;
        if (activeServerId) {
          localStorage.setItem(LAST_SERVER_KEY, activeServerId);
        } else {
          localStorage.removeItem(LAST_SERVER_KEY);
        }
      }
      return { servers, activeServerId,
        ...(state.activeServerId === serverId ? { activeServer: null, detailRequest: null } : {}),
      };
    });

    // The server is gone — drop its cached channel tree so the cache can't grow unbounded.
    useChannelStore.getState().evictServerCache(serverId);
    useMemberStore.getState().clearServer(serverId);
    useRoleStore.getState().clearServer(serverId);
    if (useMobileStore.getState().serverPageId === serverId) {
      useMobileStore.getState().showRoot("servers");
    }

    // If we were viewing the deleted server, cascade-clear server-scoped stores
    // so the open channel/messages UI doesn't linger with stale data.
    if (prevActive === serverId) {
      useChannelStore.getState().clearForServerSwitch();
      useReadStateStore.getState().clearForServerSwitch();
    }
  },

  // ─── Mute Actions ───

  setMutedServersFromReady: (ids) => {
    set({ mutedServerIds: new Set(ids) });
  },

  muteServer: async (serverId, duration) => {
    const res = await serversApi.muteServer(serverId, duration);
    if (res.success) {
      set((state) => {
        const next = new Set(state.mutedServerIds);
        next.add(serverId);
        return { mutedServerIds: next };
      });
      return true;
    }
    return false;
  },

  unmuteServer: async (serverId) => {
    const res = await serversApi.unmuteServer(serverId);
    if (res.success) {
      set((state) => {
        const next = new Set(state.mutedServerIds);
        next.delete(serverId);
        return { mutedServerIds: next };
      });
      return true;
    }
    return false;
  },

  isServerMuted: (serverId) => {
    return get().mutedServerIds.has(serverId);
  },

  toggleE2EE: async (serverId, enabled) => {
    const res = await serversApi.updateServer(serverId, { e2ee_enabled: enabled });
    // server_update WS event will trigger handleServerUpdate automatically
    if (res.success && enabled) {
      useE2EEStore.getState().checkAndPromptRecovery();
    }
    return res.success;
  },
}));
