import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useServerHandle } from "./useServerOrder";
import { useLongPressContextMenu } from "../../hooks/useLongPressContextMenu";
import { useAuthStore } from "../../stores/authStore";
import { useServerUnreadTotals } from "../../hooks/useServerUnreadTotals";
import { useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import type { ServerListItem } from "../../types";
import { resolveAssetUrl } from "../../utils/constants";
import { VerifiedBadge } from "../discovery/DiscoveryBadges";
import { searchKey } from "../../utils/mobileSearch";
import { InboxSearch } from "./MobileInbox";

export function ServerIcon({ server }: { server: ServerListItem }) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = server.icon_url;
  return url && failed !== url
    ? <img className="ch-tree-server-icon phone-server-icon" src={resolveAssetUrl(url)}
        onError={() => setFailed(url)} alt="" draggable={false} />
    : <span className="ch-tree-server-icon-fallback phone-server-icon" aria-hidden="true">
        {Array.from(server.name.trim())[0]?.toUpperCase()}
      </span>;
}

type Props = {
  covered: boolean;
  add: () => void;
  open: (id: string) => void;
  more: (e: MouseEvent, id: string, name: string) => void;
};

export default function MobileServers({ covered, add, open, more }: Props) {
  const { t } = useTranslation("servers");
  const list = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  // Hiding the tab bar gives the covered list more height and can clamp its scrollTop.
  useLayoutEffect(() => {
    if (!covered && list.current) list.current.scrollTop = lastTop.current;
  }, [covered]);
  const [query, setQuery] = useState("");
  const servers = useServerStore((s) => s.servers);
  const muted = useServerStore((s) => s.mutedServerIds);
  const loading = useServerStore((s) => s.isLoading);
  const me = useAuthStore((s) => s.user?.id);
  const members = useMemberStore((s) => s.membersByServer);
  const online = useMemberStore((s) => s.onlineUserIds);
  const voice = useVoiceStore((s) => s.voiceStates);
  const discover = useUIStore((s) => s.openDiscovery);
  const hold = useLongPressContextMenu();
  const { byServer: totals } = useServerUnreadTotals();
  const speakers = useMemo(() => {
    const byServer = new Map<string, Set<string>>();
    for (const room of Object.values(voice)) {
      for (const { server_id: id, user_id: user } of room) {
        if (!id) continue;
        const users = byServer.get(id) ?? new Set<string>();
        users.add(user);
        byServer.set(id, users);
      }
    }
    return byServer;
  }, [voice]);
  const filter = searchKey(query);
  const sortable = !filter && servers.length > 1;
  const order = useServerHandle(sortable && !covered);
  const matches = filter ? servers.filter((s) => searchKey(s.name).includes(filter)) : servers;

  function activity(id: string) {
    const count = speakers.get(id)?.size;
    if (count) return t("inVoice", { count });
    const roster = members[id];
    if (!roster?.length) return t("viewChannels");
    const present = roster.filter((member) => online.has(member.id)).length;
    return t("discovery:onlineCount", { count: present }) + " · " + t("memberCount", { count: roster.length });
  }

  return (
    <div className="phone-server-list" inert={covered} aria-hidden={covered}>
      <header className="phone-header panel-tab-bar mobile">
        <h1 className="panel-tab-title"><span className="panel-tab-title-label">{t("servers")}</span></h1>
        <button className="panel-tab-nav-btn" aria-label={t("addServer")} data-tour="add-server" onClick={add}>
          <svg width="24" height="24" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M5 12h14M12 5v14" />
          </svg>
        </button>
      </header>
      <InboxSearch label={t("discovery:searchPlaceholder")} query={query} onChange={setQuery} />
      <div ref={list} className="ch-tree inbox-list" onScroll={(e) => { if (!covered) lastTop.current = e.currentTarget.scrollTop; }}>
        {matches.map((server, index) => {
          const { id, name } = server;
          const count = totals.get(id) ?? 0;
          return (
            <div key={id} className="server-sort-row" data-server-row>
              <button className="inbox-row phone-server-row" data-unread={count > 0}
                data-tour={me && server.owner_id === me ? "server phone-owned-server" : "server"}
                onClick={() => open(id)} onContextMenu={(e) => more(e, id, name)} {...hold}>
                <ServerIcon server={server} />
                <span className="inbox-cell">
                  <span className="phone-server-info">
                    <span className="inbox-line">
                      <strong dir="auto">{name}</strong>
                      {server.verified && <VerifiedBadge title={t("discovery:verified")} />}
                    </span>
                    <span className="inbox-preview">{activity(id)}</span>
                  </span>
                  {muted.has(id) && <svg className="inbox-status" role="img" aria-label={t("dm:muted")} viewBox="0 0 24 24">
                    <path d="M3 3l18 18M6 6v9l-2 2h13M9 4a6 6 0 0 1 9 5v5M10 20q2 2 4 0" />
                  </svg>}
                  {count > 0 && <span className="ch-tree-badge" aria-label={t("unreadMessages", { count })}>
                    {count > 99 ? "99+" : count}
                  </span>}
                </span>
              </button>
              {sortable && <div tabIndex={0} role="slider" className="server-grip"
                aria-label={t("reorderServer", { name })} aria-valuemin={1}
                aria-valuemax={servers.length} aria-valuenow={index + 1}
                aria-disabled={order.saving} aria-orientation="vertical"
                onPointerDown={(e) => order.start(e, index)} onPointerMove={order.update}
                onPointerUp={order.finish} onPointerCancel={order.finish} onLostPointerCapture={order.finish}
                onKeyDown={(e) => {
                  if (e.key === "Escape") return order.cancel();
                  const delta = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                  if (!list.current || !delta) return;
                  e.preventDefault();
                  order.move(list.current, index, index + delta);
                }}>
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor">
                  {[6, 12, 18].map((y) => <g key={y}><circle cx="9" cy={y} r="1.5" /><circle cx="15" cy={y} r="1.5" /></g>)}
                </svg>
              </div>}
            </div>
          );
        })}
        {!matches.length && <div className="phone-server-empty" role="status">
          {loading ? t("common:loading") : filter ? t("common:noResults") : <>
            <strong>{t("noServers")}</strong>{t("noServersDesc")}
            <button className="phone-server-retry" onClick={add}>{t("addServer")}</button>
          </>}
        </div>}
        <button className="inbox-requests" data-tour="discover" onClick={discover}>
          <svg width="22" height="22" viewBox="0 0 24 24" strokeWidth="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="m16 8-2.5 5.5L8 16l2.5-5.5z" />
          </svg>
          {t("discover")}
        </button>
      </div>
    </div>
  );
}
