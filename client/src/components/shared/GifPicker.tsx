/**
 * GifPicker — Klipy API-powered GIF search with debounce.
 * Uses backend proxy to keep API key server-side.
 */

import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { trendingGifs, searchGifs, type GifResult } from "../../api/gif";
import PickerFrame from "./PickerFrame";

type GifPickerProps = {
  docked?: boolean;
  searching?: boolean;
  onSelect: (url: string) => void;
  onClose: () => void;
};

function GifPicker({ onSelect, onClose, docked = false, searching = false }: GifPickerProps) {
  const { t } = useTranslation("chat");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GifResult[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isUnavailable, setIsUnavailable] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const showSearch = !docked || searching;

  if (!showSearch && query) setQuery("");
  // A late trending response must never replace a newer search, or vice versa.
  const term = showSearch ? query.trim() : "";
  useEffect(() => {
    let active = true;
    async function load() {
      setIsLoading(true);
      const res = await (term ? searchGifs(term, 24) : trendingGifs(24));
      if (!active) return;
      setResults(res.success && res.data ? res.data.results : []);
      setIsUnavailable(!res.success);
      setIsLoading(false);
    }
    const timer = term ? setTimeout(load, 300) : undefined;
    if (!term) void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [term]);

  useEffect(() => {
    if (showSearch) searchRef.current?.focus({ preventScroll: true });
  }, [showSearch]);

  /** Pass selected GIF URL to parent and close */
  function handleGifClick(gif: GifResult) {
    onSelect(gif.url);
    onClose();
  }

  return (
    <PickerFrame docked={docked} onClose={onClose}>
      {showSearch && (
        <div className="gif-picker-header">
          <input
            ref={searchRef}
            type="search"
            className="gif-picker-search"
            aria-label={t("gifSearch")}
            placeholder={t("gifSearch")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {/* Content */}
      <div className="gif-picker-body">
        {isUnavailable ? (
          <div className="gif-picker-empty">{t("gifUnavailable")}</div>
        ) : isLoading && results.length === 0 ? (
          <div className="gif-picker-empty">{t("gifLoading")}</div>
        ) : results.length === 0 ? (
          <div className="gif-picker-empty">{t("gifNoResults")}</div>
        ) : (
          <div className="gif-picker-grid">
            {results.map((gif) => (
              <div
                key={gif.id}
                className="gif-picker-item"
                onClick={() => handleGifClick(gif)}
                title={gif.title}
              >
                <img
                  src={gif.preview_url}
                  alt={gif.title}
                  loading="lazy"
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Klipy attribution — required by API TOS */}
      <div className="gif-picker-footer">
        <span className="gif-picker-powered">Powered by KLIPY</span>
      </div>
    </PickerFrame>
  );
}

export default GifPicker;
