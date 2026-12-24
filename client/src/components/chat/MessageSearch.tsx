import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores/uiStore";
import { useAuthStore } from "../../stores/authStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { isE2EESettled } from "../../stores/shared/e2eeStatus";
import { useBackHandler } from "../../hooks/useBackHandler";
import Avatar from "../shared/Avatar";
import UserAvatarButton from "../shared/UserAvatarButton";
import { authorDisplayName, authorAvatarURL } from "../../utils/deletedUser";
import type { CachedDecryptedMessage } from "../../crypto/types";
import type { User } from "../../types";

/** Debounce delay (ms) */
const DEBOUNCE_MS = 300;

/** Results per page */
const LIMIT = 25;

type Hit = { id: string; content: string | null; created_at: string; author?: User; user_id?: string };
type SearchState = { messages: Hit[]; totalCount: number };

type Props = {
  channelId: string;
  encrypted?: boolean;
  initialQuery?: string;
  onClose: () => void;
  onSelect: (id: string) => void;
  closeOnSelect?: boolean;
  onQueryChange?: () => void;
  authors?: ReadonlyMap<string, Pick<User, "username" | "display_name">>;
  searchLocal?: (channelId: string, term: string) => Promise<CachedDecryptedMessage[]>;
  heldMessages?: (id: string) => Hit[] | undefined;
  searchRemote: (term: string, limit: number, offset: number, signal: AbortSignal) => Promise<{ messages: Hit[]; total_count: number } | null>;
  blockedIds?: string[];
  formatContent?: (text: string) => string;
};

export default function MessageSearch({
  channelId, onClose, initialQuery = "", encrypted, onSelect, searchLocal,
  heldMessages, searchRemote, blockedIds, formatContent, authors, closeOnSelect = true, onQueryChange,
}: Props) {
  const { t, i18n } = useTranslation("chat");
  const owner = useAuthStore((s) => s.user?.id);
  const phone = useUIStore((s) => s.singleConversation);
  useBackHandler(onClose);
  const ready = useE2EEStore((s) => isE2EESettled(s.initStatus));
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
    const controller = new AbortController();
    async function load() {
      try {
        if (!owner || useAuthStore.getState().user?.id !== owner) return;
        if (encrypted) {
          if (!searchLocal) return;
          const cached = await searchLocal(channelId, term);
          if (!active) return;
          const held = new Map(heldMessages?.(channelId)?.map((msg) => [msg.id, msg]));
          const visible = cached.flatMap((c) => {
            const original = held.get(c.messageId);
            const sender = original?.user_id ?? original?.author?.id ?? c.senderId;
            if (blockedIds && (!sender || blockedIds.includes(sender))) return [];
            return [{ id: c.messageId, content: c.content, created_at: new Date(c.timestamp).toISOString(),
              user_id: sender, author: original?.author, timestamp: c.timestamp }];
          });
          const messages = visible.sort((a, b) => b.timestamp - a.timestamp).slice(offset, offset + LIMIT);
          setResults({ messages, totalCount: visible.length });
        } else {
          const page = await searchRemote(term, LIMIT, offset, controller.signal);
          if (active) setResults(page ? { messages: page.messages, totalCount: page.total_count } : "error");
        }
      } catch {
        if (active) setResults("error");
      }
    }
    const timer = setTimeout(load, DEBOUNCE_MS);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [available, encrypted, channelId, term, offset, searchRemote, searchLocal, heldMessages, owner, blockedIds]);

  function change(value: string, pageOffset = 0) {
    if (term !== value.trim() || offset !== pageOffset) setResults(null);
    onQueryChange?.();
    setQuery(value);
    setOffset(pageOffset);
  }

  const page = available && results !== "error" ? results : null;
  const hits = page?.messages.filter((hit) => !blockedIds?.includes(hit.user_id ?? hit.author?.id ?? ""));
  const totalPages = page ? Math.ceil(page.totalCount / LIMIT) : 0;
  const status = !available ? t("searchNotReady") : !term ? t("searchHint")
    : results === "error" ? t("searchFailed") : !page ? t("searching")
    : hits?.length ? t("searchResultCount", { count: page.totalCount }) : t("noSearchResults");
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
        <p role="status" className={hits?.length ? "search-count" : "search-empty"}>{status}</p>
        {hits?.map((msg) => {
          const member = msg.user_id ? authors?.get(msg.user_id) : undefined;
          const name = msg.author ? authorDisplayName(msg.author) : member?.display_name || member?.username || t("unknownUser");
          const content = formatContent ? formatContent(msg.content ?? "") : msg.content ?? "";
          const match = content.toLocaleLowerCase().indexOf(term.toLocaleLowerCase());
          const start = phone ? Math.max(0, match - 40) : 0;
          return (
            <div key={msg.id} className="search-result-item dm-search-hit"
              onClick={() => { onSelect(msg.id); if (closeOnSelect) onClose(); }}>
              <button type="button" className="search-hit-target"
                aria-label={[name, content || msg.created_at].filter(Boolean).join(" ")} />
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
