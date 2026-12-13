/**
 * GifPicker — Klipy API-powered GIF search with debounce and viewport-aware positioning.
 * Uses backend proxy to keep API key server-side.
 */

import { useState, useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { trendingGifs, searchGifs, type GifResult } from "../../api/gif";
import { useNarrowChat } from "../../hooks/useNarrowChat";
import { useAnchoredPicker } from "../../hooks/useAnchoredPicker";

type GifPickerProps = {
  docked?: boolean;
  searching?: boolean;
  onSelect: (url: string) => void;
  onClose: () => void;
};

function GifPicker({ onSelect, onClose, docked = false, searching = false }: GifPickerProps) {
  const { t } = useTranslation("chat");
  const narrow = useNarrowChat();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GifResult[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isUnavailable, setIsUnavailable] = useState(false);

  const pickerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { markerRef, box } = useAnchoredPicker(!docked && !narrow, pickerRef);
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

  // Close on click outside
  useEffect(() => {
    if (docked) return;
    function handleClickOutside(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleClickOutside);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [onClose, docked]);

  // The phone drawer handles Escape and Back together.
  useEffect(() => {
    if (docked) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, docked]);

  /** Pass selected GIF URL to parent and close */
  function handleGifClick(gif: GifResult) {
    onSelect(gif.url);
    onClose();
  }

  // Hidden until measured — one frame at the wrong coordinates reads as a flicker.
  let style: CSSProperties | undefined;
  if (!docked && !narrow) {
    style = box
      ? ({ top: box.top, left: box.left, "--gif-picker-max-h": `${box.maxHeight}px` } as CSSProperties)
      : { visibility: "hidden" };
  }

  const content = (
    <div
      className={docked ? "phone-gif-picker" : `gif-picker ${narrow ? "gif-picker-sheet" : "gif-picker-anchored"}`}
      ref={pickerRef}
      style={style}
    >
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
    </div>
  );

  if (docked) return content;

  // Portaled either way to escape `.chat-area`'s overflow/containment. The marker span stays
  // behind so the anchored variant can still find the button it belongs to.
  if (narrow) {
    return createPortal(
      <>
        <div className="picker-backdrop" onClick={onClose} />
        {content}
      </>,
      document.body
    );
  }

  return (
    <>
      <span ref={markerRef} className="picker-marker" aria-hidden="true" />
      {createPortal(content, document.body)}
    </>
  );
}

export default GifPicker;
