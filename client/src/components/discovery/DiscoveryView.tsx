import { useBackHandler } from "../../hooks/useBackHandler";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { useUIStore } from "../../stores/uiStore";
import { openMobileServer } from "../../stores/shared/mobileServer";
import { useServerStore } from "../../stores/serverStore";
import { useToastStore } from "../../stores/toastStore";
import { useDiscovery } from "../../hooks/useDiscovery";
import { joinPublicServer, type PublicServerListItem } from "../../api/discovery";
import { SERVER_CATEGORIES, categoryLabelKey } from "../../constants/serverCategories";
import { InboxSearch } from "../layout/MobileInbox";
import MobilePage from "../layout/MobilePage";
import DiscoveryServerCard, { type JoinStatus } from "./DiscoveryServerCard";
import ReportServerModal from "./ReportServerModal";

type DiscoveryViewProps = { phone: true; tabId?: never } | { phone?: false; tabId: string };

function DiscoveryView({ phone, tabId }: DiscoveryViewProps) {
  const { t } = useTranslation("discovery");
  const { t: tSettings } = useTranslation("settings");
  const closeDiscovery = useUIStore((s) => s.closeDiscovery);
  const addToast = useToastStore((s) => s.addToast);

  const {
    category,
    setCategory,
    queryKey,
    searchInput,
    setSearchInput,
    page,
    setPage,
    totalPages,
    items,
    featured,
    loading,
    showFeatured,
    failed,
    retry,
  } = useDiscovery();

  const view = useRef<HTMLDivElement>(null);
  const [joinStatus, setJoinStatus] = useState<Record<string, JoinStatus>>({});
  const [reportTarget, setReportTarget] = useState<PublicServerListItem | null>(null);

  useBackHandler(() => setReportTarget(null), !!reportTarget);

  // Close only the topmost surface.
  useEffect(() => {
    if (!phone && !reportTarget) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (reportTarget) setReportTarget(null);
      else closeDiscovery();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDiscovery, phone, reportTarget]);

  async function handleJoin(item: PublicServerListItem) {
    if (joinStatus[item.id] || item.is_member) return;
    setJoinStatus((s) => ({ ...s, [item.id]: "joining" }));

    const owner = useAuthStore.getState().user?.id;
    const res = await joinPublicServer(item.id);
    if (owner !== useAuthStore.getState().user?.id) return;
    if (res.success && res.data) {
      if (res.data.pending) {
        setJoinStatus((s) => ({ ...s, [item.id]: "pending" }));
        addToast("info", t("requestSent"));
        return;
      }
      const server = res.data.server;
      if (server) {
        // A delayed join must not take focus from another tab or split pane.
        const ui = useUIStore.getState();
        const current = view.current?.isConnected && (phone
          ? ui.discoveryOpen
          : ui.panels[ui.activePanelId]?.activeTabId === tabId);
        useServerStore.getState().acceptMembership(server, !phone && !!current);
        if (!current) {
          if (view.current) setJoinStatus((s) => ({ ...s, [item.id]: "joined" }));
          return;
        }
        if (phone) {
          openMobileServer(server.id);
          closeDiscovery();
        } else {
          ui.closeTab(ui.activePanelId, tabId);
        }
        addToast("success", t("joined"));
        return;
      }
    }
    setJoinStatus((s) => {
      const next = { ...s };
      delete next[item.id];
      return next;
    });
    addToast("error", res.error ?? t("joinError"));
  }

  const renderGrid = (list: PublicServerListItem[]) => (
    <div className="disc-grid">
      {list.map((item) => (
        <DiscoveryServerCard
          key={item.id}
          item={item}
          phone={phone}
          status={joinStatus[item.id] ?? "idle"}
          onJoin={handleJoin}
          onReport={setReportTarget}
        />
      ))}
    </div>
  );

  const content = (
    <div ref={view} className={phone ? "phone-discovery" : "disc-view"}>
      {phone ? (
        <>
          <header className="phone-header panel-tab-bar mobile">
            <button className="panel-tab-nav-btn" aria-label={t("common:back")} onClick={closeDiscovery}>
              <svg width="24" height="24" viewBox="0 0 24 24" strokeWidth="2" aria-hidden="true">
                <path d="m15 5-7 7 7 7" />
              </svg>
            </button>
            <h1 className="panel-tab-title"><span className="panel-tab-title-label">{t("servers:discover")}</span></h1>
          </header>
          <InboxSearch query={searchInput} onChange={setSearchInput} label={t("searchPlaceholder")} />
        </>
      ) : (
        <div className="disc-header">
          <h1 className="disc-title">{t("title")}</h1>
          <p className="disc-subtitle">{t("subtitle")}</p>
          <div className="disc-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label={t("searchPlaceholder")}
              placeholder={t("searchPlaceholder")}
              className="disc-search-input"
              autoFocus
            />
          </div>
        </div>
      )}

      {/* Category tabs */}
      <div className="disc-tabs">
        <button
          className={`disc-tab${category === "" ? " active" : ""}`}
          aria-pressed={category === ""}
          onClick={() => setCategory("")}
        >
          {t("allCategories")}
        </button>
        {SERVER_CATEGORIES.map((c) => (
          <button
            key={c}
            className={`disc-tab${category === c ? " active" : ""}`}
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
          >
            {tSettings(categoryLabelKey(c))}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="disc-content" key={phone ? queryKey : undefined}>
        {showFeatured && featured.length > 0 && (
          <section className="disc-section">
            <h2 className="disc-section-title">{t("featured")}</h2>
            {renderGrid(featured)}
          </section>
        )}

        <section className="disc-section">
          {(!showFeatured || featured.length === 0) ? null : (
            <h2 className="disc-section-title">{t("allServers")}</h2>
          )}

          {failed ? (
            <div className="disc-empty" role="alert">
              <button className="disc-page-btn" onClick={retry}>{t("retryDirectory")}</button>
            </div>
          ) : loading && items.length === 0 ? (
            <p className="disc-empty">{t("loading", { ns: "common" })}</p>
          ) : items.length === 0 ? (
            <p className="disc-empty">{t("empty")}</p>
          ) : (
            <>
              {renderGrid(items)}
              {totalPages > 1 && (
                <div className="disc-pagination">
                  <button
                    className="disc-page-btn"
                    disabled={page <= 1}
                    onClick={() => setPage(page - 1)}
                  >
                    {t("prev")}
                  </button>
                  <span className="disc-page-info">{t("pageOf", { page, total: totalPages })}</span>
                  <button
                    className="disc-page-btn"
                    disabled={page >= totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    {t("next")}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {reportTarget && (
        <ReportServerModal
          serverId={reportTarget.id}
          serverName={reportTarget.name}
          onClose={() => setReportTarget(null)}
        />
      )}
    </div>
  );

  return phone
    ? <MobilePage onBack={closeDiscovery}>{content}</MobilePage>
    : content;
}

export default DiscoveryView;
