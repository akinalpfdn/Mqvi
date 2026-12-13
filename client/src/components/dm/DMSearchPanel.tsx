/** DMSearchPanel — DM message search panel. Same pattern as channel SearchPanel. */

import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores/uiStore";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { searchCachedDMMessages } from "../../crypto/keyStorage";
import { useBackHandler } from "../../hooks/useBackHandler";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { authorDisplayName, authorAvatarURL } from "../../utils/deletedUser";
import type { DMMessage } from "../../types";

/** Debounce delay (ms) */
const DEBOUNCE_MS = 300;

/** Results per page */
const LIMIT = 25;

type DMSearchPanelProps = {
  channelId: string;
  initialQuery?: string;
  onClose: () => void;
};

type Hit = Pick<DMMessage, "id" | "content" | "created_at"> & Partial<Pick<DMMessage, "author">>;
type SearchState = { messages: Hit[]; totalCount: number };

function DMSearchPanel(props: DMSearchPanelProps) {
  const owner = useAuthStore((s) => s.user?.id);
  const encrypted = useDMStore((s) => s.channels.find((c) => c.id === props.channelId)?.e2ee_enabled);
  // A new account, conversation or encryption policy must not inherit the query.
  const scope = JSON.stringify([owner, props.channelId, encrypted]);
  const [initialScope] = useState(scope);
  return <Search key={scope} {...props} initialQuery={scope === initialScope ? props.initialQuery : ""}
    encrypted={owner ? encrypted : undefined} />;
}

function Search({ channelId, onClose, initialQuery = "", encrypted }: DMSearchPanelProps & { encrypted?: boolean }) {
  const { t, i18n } = useTranslation("chat");
  const owner = useAuthStore((s) => s.user?.id);
  const phone = useUIStore((s) => s.singleConversation);
  useBackHandler(onClose);
  const ready = useE2EEStore((s) => s.initStatus === "ready");
  const searchMessages = useDMStore((s) => s.searchMessages);
  const setScrollToMessageId = useDMStore((s) => s.setScrollToMessageId);
  const [query, setQuery] = useState(initialQuery);
  const [offset, setOffset] = useState(0);
  const [results, setResults] = useState<SearchState | "error" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const available = encrypted === false || (encrypted === true && ready);

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!term || !available) return;
    let active = true;
    async function load() {
      try {
        if (!owner || useAuthStore.getState().user?.id !== owner) return;
        if (encrypted) {
          const cached = await searchCachedDMMessages(channelId, term);
          if (!active) return;
          const held = useDMStore.getState().messagesByChannel[channelId] ?? [];
          const messages = cached.sort((a, b) => b.timestamp - a.timestamp)
            .slice(offset, offset + LIMIT).map((c) => ({
              id: c.messageId, content: c.content, created_at: new Date(c.timestamp).toISOString(),
              author: held.find((m) => m.id === c.messageId)?.author,
            }));
          setResults({ messages, totalCount: cached.length });
        } else {
          // Never fall back to remote search while keys or channel metadata are missing.
          if (useDMStore.getState().channels.find((c) => c.id === channelId)?.e2ee_enabled !== false) return;
          const page = await searchMessages(channelId, term, LIMIT, offset);
          if (active) setResults(page ? { messages: page.messages, totalCount: page.total_count } : "error");
        }
      } catch {
        if (active) setResults("error");
      }
    }
    const timer = setTimeout(load, DEBOUNCE_MS);
    return () => { active = false; clearTimeout(timer); };
  }, [available, encrypted, channelId, term, offset, searchMessages, owner]);

  function change(value: string, pageOffset = 0) {
    if (term !== value.trim() || offset !== pageOffset) setResults(null);
    setQuery(value);
    setOffset(pageOffset);
  }

  const page = available && results !== "error" ? results : null;
  const totalPages = page ? Math.ceil(page.totalCount / LIMIT) : 0;
  const status = !available ? t("searchNotReady") : !term ? t("searchHint")
    : results === "error" ? t("searchFailed") : !page ? t("searching")
    : page.messages.length ? t("searchResultCount", { count: page.totalCount }) : t("noSearchResults");
  const close = (
    <button type="button" onClick={onClose} className="search-close" aria-label={t("common:close")}>
      <svg width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d={phone ? "m11 5-7 7 7 7M4 12h16" : "M6 18L18 6M6 6l12 12"} />
      </svg>
    </button>
  );

  const matches = (
    <>
      {encrypted && <p className="search-e2ee-note">{t("e2ee:clientSearchNote")}</p>}
      <div className="search-results" key={offset}>
        <p role="status" className={page?.messages.length ? "search-count" : "search-empty"}>{status}</p>
        {page?.messages.map((msg) => {
          const name = msg.author ? authorDisplayName(msg.author) : "";
          const content = msg.content ?? "";
          const match = content.toLocaleLowerCase().indexOf(term.toLocaleLowerCase());
          const start = phone ? Math.max(0, match - 40) : 0;
          return (
            <div key={msg.id} className="search-result-item dm-search-hit" role="button" tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); }
              }}
              onClick={() => { setScrollToMessageId(msg.id); onClose(); }}>
              <div className="search-result-header">
                {msg.author && <UserAvatarButton user={msg.author} label={name}>
                  <Avatar name={name} avatarUrl={authorAvatarURL(msg.author)} size={phone ? 36 : 18} />
                </UserAvatarButton>}
                <span className="search-result-author">{name}</span>
                <time className="search-result-time" dateTime={msg.created_at}>
                  {new Date(msg.created_at).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}
                </time>
              </div>
              <div className="search-result-content" dir="auto">
                {start > 0 && "…"}
                {phone && match >= 0 ? <>{content.slice(start, match)}<mark>{content.slice(match, match + term.length)}</mark>{content.slice(match + term.length)}</> : content}
              </div>
            </div>
          );
        })}
      </div>
      {totalPages > 1 && (
        <div className="search-pagination">
          <button onClick={() => change(query, offset - LIMIT)} disabled={!offset} className="search-page-btn">{t("searchPrev")}</button>
          <span className="search-page-info">{offset / LIMIT + 1} / {totalPages}</span>
          <button onClick={() => change(query, offset + LIMIT)} disabled={offset + LIMIT >= (page?.totalCount ?? 0)}
            className="search-page-btn">{t("searchNext")}</button>
        </div>
      )}
    </>
  );

  return (
    <section className={phone ? "phone-dm-search" : "search-panel"} aria-label={t("searchMessages")}>
      {!phone && <div className="search-header"><span className="search-header-title">{t("searchMessages")}</span>{close}</div>}
      <div className="search-input-wrap">
        {phone ? close : <svg className="search-input-icon" width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>}
        <input ref={input} type="search" className="search-input" autoComplete="off"
          value={query} onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
          aria-label={t("searchMessages")} placeholder={t("searchPlaceholder")} />
      </div>
      {phone ? term && <div className="dm-search-matches">{matches}</div> : matches}
    </section>
  );
}

export default DMSearchPanel;
