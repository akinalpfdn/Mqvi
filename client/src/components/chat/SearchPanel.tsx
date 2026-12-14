/** SearchPanel — Message search with debounced input and pagination. */

import { useState, useCallback, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { searchMessages } from "../../api/search";
import { searchCachedMessages } from "../../crypto/keyStorage";
import { useServerStore, selectServerE2EE } from "../../stores/serverStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useBlockStore } from "../../stores/blockStore";
import { useBackHandler } from "../../hooks/useBackHandler";
import type { SearchResult } from "../../api/search";
import type { Message } from "../../types";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { authorDisplayName, authorAvatarURL } from "../../utils/deletedUser";
import { useActiveMembers } from "../../stores/memberStore";
import { useActiveRoles } from "../../stores/roleStore";
import { mentionsToText } from "../../utils/mentions";

/** Debounce delay (ms) */
const DEBOUNCE_MS = 300;

type SearchPanelProps = {
  channelId?: string;
  /**
   * The server the channel belongs to. Required rather than read from the active server: a tab can
   * hold a channel of a non-active server, and querying the active server's index for a channel it
   * does not contain returns nothing at all.
   */
  serverId?: string;
  onClose: () => void;
  initialQuery?: string;
  /** Navigate to message's channel on result click */
  onSelectResult?: (message: Message) => void;
};

function SearchPanel({ channelId, serverId, onClose, initialQuery = "", onSelectResult }: SearchPanelProps) {
  const { t } = useTranslation("chat");
  const { t: tE2ee } = useTranslation("e2ee");
  useBackHandler(onClose);
  const members = useActiveMembers();
  const roles = useActiveRoles();
  const isE2EEReady = useE2EEStore((s) => s.initStatus === "ready");
  // The prop wins; the active server is only a floor. A tab opened before the server list loaded
  // carries no serverInfo for its whole life, and dropping the fallback entirely made search in
  // that tab return nothing — the same shape ChannelChatProvider and MentionAutocomplete use.
  const activeServerId = useServerStore((s) => s.activeServerId);
  const effectiveServerId = serverId ?? activeServerId ?? undefined;

  // E2EE is per-server. Plaintext servers can use backend FTS5; only route through the IndexedDB
  // cache when THIS panel's server is encrypted — not whichever server happens to be active.
  const serverE2eeEnabled = useServerStore(selectServerE2EE(effectiveServerId));
  // undefined means the server list has not arrived. Treating that as "not encrypted" sent the
  // query to the backend FTS index, which holds no plaintext for an encrypted server — a silent
  // zero-result search. Assume encrypted until we know otherwise.
  const useLocalSearch = (serverE2eeEnabled ?? true) && isE2EEReady;
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResult | null>(null);
  const known = useBlockStore((s) => s.hasLoaded);
  const blockedUserIds = useBlockStore((s) => s.blockedUserIds);
  const visibleResults = known ? results?.messages.filter((m) => !blockedUserIds.includes(m.user_id)) ?? [] : [];
  const [isSearching, setIsSearching] = useState(false);
  const [offset, setOffset] = useState(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const limit = 25;

  // Auto-focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const doSearch = useCallback(
    async (searchQuery: string, searchOffset: number) => {
      if (searchQuery.trim().length < 1) {
        setResults(null);
        return;
      }

      setIsSearching(true);

      // E2EE active — client-side IndexedDB search (server has NULL content)
      if (useLocalSearch && channelId) {
        try {
          const matches = await searchCachedMessages(channelId, searchQuery.trim());
          const { blockedUserIds, hasLoaded } = useBlockStore.getState();
          const cached = matches.filter((m) => hasLoaded && m.senderId && !blockedUserIds.includes(m.senderId));
          // Simulate pagination (IndexedDB returns all results)
          const total = cached.length;
          const paged = cached
            .sort((a, b) => b.timestamp - a.timestamp) // newest first
            .slice(searchOffset, searchOffset + limit);

          // CachedDecryptedMessage -> Message minimal format for rendering
          const messages: Message[] = paged.map((c) => ({
            id: c.messageId,
            channel_id: c.channelId,
            user_id: c.senderId ?? "",
            content: c.content,
            created_at: new Date(c.timestamp).toISOString(),
            edited_at: null,
            attachments: [],
            mentions: [],
            role_mentions: [],
            reactions: [],
            reply_to_id: null,
            referenced_message: null,
            author: { id: "", username: "", display_name: null, avatar_url: null, status: "offline" as const, custom_status: null, email: null, language: "en", is_platform_admin: false, has_seen_download_prompt: false, has_seen_welcome: false, dm_privacy: "message_request" as const, created_at: "" },
            encryption_version: 1,
          }));

          setResults({ messages, total_count: total });
        } catch {
          setResults({ messages: [], total_count: 0 });
        }
        setIsSearching(false);
        return;
      }

      // Plaintext — server-side FTS5 search
      if (!effectiveServerId || selectServerE2EE(effectiveServerId)(useServerStore.getState()) !== false) {
        setResults({ messages: [], total_count: 0 });
        setIsSearching(false);
        return;
      }
      const res = await searchMessages(effectiveServerId, searchQuery.trim(), channelId, limit, searchOffset);
      if (res.success && res.data) {
        setResults(res.data);
      } else {
        setResults({ messages: [], total_count: 0 });
      }
      setIsSearching(false);
    },
    [channelId, effectiveServerId, useLocalSearch]
  );

  /** Debounced search on input change */
  useEffect(() => {
    if (!initialQuery.trim()) return;
    const timer = setTimeout(() => doSearch(initialQuery, 0), 0);
    return () => clearTimeout(timer);
  }, [initialQuery, doSearch]);

  function handleInputChange(value: string) {
    setQuery(value);
    setOffset(0);

    if (debounceRef.current) clearTimeout(debounceRef.current);

    debounceRef.current = setTimeout(() => {
      doSearch(value, 0);
    }, DEBOUNCE_MS);
  }

  /** Next page */
  function handleNextPage() {
    const newOffset = offset + limit;
    setOffset(newOffset);
    doSearch(query, newOffset);
  }

  /** Previous page */
  function handlePrevPage() {
    const newOffset = Math.max(0, offset - limit);
    setOffset(newOffset);
    doSearch(query, newOffset);
  }

  function formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString([], {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const totalPages = results ? Math.ceil(results.total_count / limit) : 0;
  const currentPage = Math.floor(offset / limit) + 1;

  return (
    <div className="search-panel">
      {/* Header */}
      <div className="search-header">
        <span className="search-header-title">{t("searchMessages")}</span>
        <button onClick={onClose} className="search-close">
          <svg style={{ width: 16, height: 16 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Search input */}
      <div className="search-input-wrap">
        <svg className="search-input-icon" style={{ width: 14, height: 14 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => handleInputChange(e.target.value)}
          placeholder={t("searchPlaceholder")}
          className="search-input"
        />
      </div>

      {/* E2EE client-side search note — only when server is actually encrypted */}
      {useLocalSearch && (
        <p className="search-e2ee-note">{tE2ee("clientSearchNote")}</p>
      )}

      {/* Results */}
      <div className="search-results">
        {isSearching ? (
          <p className="search-empty">{t("searching")}</p>
        ) : !results ? (
          <p className="search-empty">{t("searchHint")}</p>
        ) : visibleResults.length === 0 ? (
          <p className="search-empty">{t("noSearchResults")}</p>
        ) : (
          <>
            <p className="search-count">
              {t("searchResultCount", { count: results.total_count })}
            </p>
            {visibleResults.map((msg) => {
              const displayName = authorDisplayName(msg.author);
              const avatarUrl = authorAvatarURL(msg.author);

              return (
                <div
                  key={msg.id}
                  className="search-result-item"
                  onClick={() => onSelectResult?.(msg)}
                >
                  <button type="button" className="search-hit-target"
                    aria-label={[displayName, msg.content || msg.created_at].join(" ")} />
                  <div className="search-result-header">
                    <UserAvatarButton user={msg.author} label={displayName}>
                      <Avatar
                        name={displayName}
                        avatarUrl={avatarUrl}
                        size={18}
                      />
                    </UserAvatarButton>
                    <span className="search-result-author">{displayName}</span>
                    <span className="search-result-time">{formatDate(msg.created_at)}</span>
                  </div>
                  <div className="search-result-content">
                    {msg.content ? mentionsToText(msg.content, members, roles) : ""}
                  </div>
                </div>
              );
            })}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="search-pagination">
                <button
                  onClick={handlePrevPage}
                  disabled={currentPage <= 1}
                  className="search-page-btn"
                >
                  {t("searchPrev")}
                </button>
                <span className="search-page-info">
                  {currentPage} / {totalPages}
                </span>
                <button
                  onClick={handleNextPage}
                  disabled={currentPage >= totalPages}
                  className="search-page-btn"
                >
                  {t("searchNext")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default SearchPanel;
