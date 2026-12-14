/** QuickSwitcher — Ctrl+K channel/DM search popup with keyboard navigation. */

import { useBackHandler } from "../../hooks/useBackHandler";
import { useState, useEffect, useRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore, type TabServerInfo } from "../../stores/uiStore";
import { useChannelStore } from "../../stores/channelStore";
import { useServerStore } from "../../stores/serverStore";
import { useDMStore } from "../../stores/dmStore";
import type { Channel, DMChannelWithUser } from "../../types";
import { authorDisplayName } from "../../utils/deletedUser";

type SwitcherItem = {
  id: string;
  label: string;
  type: "channel" | "dm";
  /** Channel type ("text" | "voice"), undefined for DMs */
  channelType?: string;
  /** Category name (channels only) */
  category?: string;
};

function QuickSwitcher() {
  const isOpen = useUIStore((s) => s.quickSwitcherOpen);
  return isOpen ? <SwitcherDialog /> : null;
}

function SwitcherDialog() {
  const { t } = useTranslation("common");
  const phone = useUIStore((s) => s.singleConversation);
  const closeQuickSwitcher = useUIStore((s) => s.closeQuickSwitcher);
  useBackHandler(closeQuickSwitcher);
  const openTab = useUIStore((s) => s.openTab);
  const categories = useChannelStore((s) => s.categories);
  const selectChannel = useChannelStore((s) => s.selectChannel);
  const servers = useServerStore((s) => s.servers);
  const activeServerId = useServerStore((s) => s.activeServerId);
  const dmChannels = useDMStore((s) => s.channels);
  const selectDM = useDMStore((s) => s.selectDM);

  const [query, setQuery] = useState("");
  const [cursor, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  // Merge all searchable items into a flat list
  const allItems = useMemo((): SwitcherItem[] => {
    const channelItems: SwitcherItem[] = categories.flatMap((cg) =>
      cg.channels.map((ch: Channel) => ({
        id: ch.id,
        label: ch.name,
        type: "channel" as const,
        channelType: ch.type,
        category: cg.category.name,
      }))
    );

    const dmItems: SwitcherItem[] = dmChannels.map((dm: DMChannelWithUser) => ({
      id: dm.id,
      label: authorDisplayName(dm.other_user, "DM"),
      type: "dm" as const,
    }));

    return [...channelItems, ...dmItems];
  }, [categories, dmChannels]);

  // Filter by query
  const filtered = useMemo(() => {
    if (!query.trim()) return allItems;
    const lowerQuery = query.toLowerCase();
    return allItems.filter((item) =>
      item.label.toLowerCase().includes(lowerQuery)
    );
  }, [allItems, query]);

  const lastIndex = Math.max(0, filtered.length - 1);
  const selectedIndex = Math.min(cursor, lastIndex);

  /** Navigate to selected item */
  function handleSelect(item: SwitcherItem) {
    if (item.type === "channel") {
      selectChannel(item.id);
      const tabType = item.channelType === "voice" ? "voice" : "text";
      // Attach server info to tab for multi-server
      let serverInfo: TabServerInfo | undefined;
      if (activeServerId) {
        const srv = servers.find((s) => s.id === activeServerId);
        if (srv) {
          serverInfo = { serverId: srv.id, serverName: srv.name, serverIconUrl: srv.icon_url };
        }
      }
      openTab(item.id, tabType, item.label, serverInfo);
    } else {
      selectDM(item.id);
      openTab(item.id, "dm", item.label);
    }
    closeQuickSwitcher();
  }

  /** Keyboard navigation */
  function handleKeyDown(e: React.KeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setSelectedIndex(Math.min(selectedIndex + 1, lastIndex));
        break;
      case "ArrowUp":
        e.preventDefault();
        setSelectedIndex(Math.max(selectedIndex - 1, 0));
        break;
      case "Enter":
        e.preventDefault();
        if (filtered[selectedIndex]) {
          handleSelect(filtered[selectedIndex]);
        }
        break;
      case "Escape":
        e.preventDefault();
        closeQuickSwitcher();
        break;
    }
  }

  return (
    <div className={phone ? "quick-switcher-overlay phone-switcher" : "quick-switcher-overlay"} onClick={closeQuickSwitcher}>
      <div className="quick-switcher" role="dialog" aria-modal="true" aria-label={t("quickSwitcher")} onClick={(e) => e.stopPropagation()}>
        {/* Search input */}
        <input
          ref={inputRef}
          className="qs-input"
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={handleKeyDown}
          aria-label={t("quickSwitcherPlaceholder")}
          placeholder={t("quickSwitcherPlaceholder")}
        />

        {phone && <button className="qs-close" aria-label={t("close")} onClick={closeQuickSwitcher}>
          <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>}

        {/* Results */}
        <div className="qs-results">
          {filtered.length === 0 ? (
            <div className="qs-empty">{t("noResults")}</div>
          ) : (
            filtered.map((item, i) => (
              <button
                key={item.id}
                className={`qs-item${i === selectedIndex ? " qs-selected" : ""}`}
                onClick={() => handleSelect(item)}
                onMouseEnter={() => setSelectedIndex(i)}
              >
                <span className="qs-icon">
                  {item.type === "channel" ? (
                    item.channelType === "voice" ? "🔊" : "#"
                  ) : (
                    "@"
                  )}
                </span>
                <span className="qs-label">{item.label}</span>
                {item.category && (
                  <span className="qs-category">{item.category}</span>
                )}
              </button>
            ))
          )}
        </div>

        {/* Keyboard hints */}
        {!phone && <div className="qs-footer">
          <span>↑↓ {t("search")}</span>
          <span>↵ {t("confirm")}</span>
          <span>esc {t("close")}</span>
        </div>}
      </div>
    </div>
  );
}

export default QuickSwitcher;
