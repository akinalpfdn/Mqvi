/**
 * EmojiPickerPanel — @emoji-mart/react wrapper with viewport-aware positioning.
 *
 * Not imported directly. EmojiPicker.tsx lazy-loads this module so @emoji-mart/data (27 MB on
 * disk, and the bulk of it in the bundle) stays out of the initial load.
 */

import { useState, useEffect, useLayoutEffect, useRef, useCallback, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import Picker from "@emoji-mart/react";
import data from "@emoji-mart/data";
import turkish from "@emoji-mart/data/i18n/tr.json";
import { useNarrowChat } from "../../hooks/useNarrowChat";
import { useAnchoredPicker } from "../../hooks/useAnchoredPicker";
import { selectThemeScheme, useSettingsStore } from "../../stores/settingsStore";

/** Where the picker opens. Each place but the drawer has a button that also closes it. */
type EmojiPickerPlace =
  /** The phone's composer drawer. */
  | { docked: true; column?: never; toggle?: never }
  /**
   * Rendered inside the chat column. `.chat-area` is both `position:relative` and
   * `overflow-x:hidden`, so it is the containing block for an absolutely positioned popover AND
   * clips it — the picker was cut off at the column edge. Set this and the panel portals to
   * <body> instead: a centered sheet when the column is narrow, otherwise a popover anchored to
   * the button, which has to share a wrapper with the picker.
   */
  | { column: true; docked?: never; toggle?: never }
  /** Outside the chat column: an in-flow popover, opened by this button. */
  | { toggle: RefObject<HTMLElement | null>; docked?: never; column?: never };

export type EmojiPickerProps = EmojiPickerPlace & {
  searching?: boolean;
  onSelect: (emoji: string) => void;
  onClose: () => void;
};

// Gap to the anchor (mirrors the 6px margin in CSS), clearance to the window edge, and the
// smallest panel still worth showing rather than collapsing to a sliver.
const GAP = 6;
const EDGE = 8;
const MIN_HEIGHT = 220;

function EmojiPickerPanel({ onSelect, onClose, column, docked, toggle, searching = false }: EmojiPickerProps) {
  const { i18n } = useTranslation();
  const scheme = useSettingsStore(selectThemeScheme);
  const narrow = useNarrowChat();
  const pickerRef = useRef<HTMLDivElement>(null);
  const [flipped, setFlipped] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number>();

  const sheet = !!column && narrow;
  const anchored = !!column && !narrow;
  const { markerRef, box } = useAnchoredPicker(anchored, pickerRef);

  // In-flow variant (settings, channel rename, soundboard — outside the clipping column): pick the
  // roomier side and cap the panel to it, so a short window cannot push it off-screen.
  useEffect(() => {
    if (column || docked) return;
    const anchor = pickerRef.current?.parentElement;
    if (!anchor) return;

    const place = () => {
      const node = pickerRef.current;
      if (!node) return;
      // The rename and name-field wrappers render the picker in flow and position the wrapper
      // themselves, so this geometry is not ours to compute.
      if (getComputedStyle(node).position !== "absolute") return;
      const rect = anchor.getBoundingClientRect();
      const above = rect.top - GAP - EDGE;
      const below = window.innerHeight - rect.bottom - GAP - EDGE;
      const openDown = below > above;
      setFlipped(openDown);
      setMaxHeight(Math.max(MIN_HEIGHT, Math.floor(openDown ? below : above)));
    };

    const raf = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", place);
    };
  }, [column, docked]);

  // Close on click outside
  useEffect(() => {
    if (docked) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      // Its own button toggles it: closing here would let the click that follows open it again.
      const opener = toggle ? toggle.current : markerRef.current?.parentElement;
      if (opener?.contains(target)) return;
      if (pickerRef.current && !pickerRef.current.contains(target)) {
        onClose();
      }
    }

    // Defer to avoid the same click that opened the picker immediately closing it
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [onClose, docked, toggle, markerRef]);

  // The phone drawer handles Escape and Back together.
  useEffect(() => {
    if (docked) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, docked]);

  const handleEmojiSelect = useCallback(
    (emoji: { native: string }) => {
      onSelect(emoji.native);
      if (!docked) onClose();
    },
    [onSelect, onClose, docked]
  );

  // Pierce shadow DOM to make internal background transparent for frosted glass
  useEffect(() => {
    if (!pickerRef.current) return;
    const el = pickerRef.current.querySelector("em-emoji-picker");
    if (!el?.shadowRoot) return;
    const style = document.createElement("style");
    // Grid stays transparent (frosted host shows through), but category headers need a fill, or frost of
    // their own, so emojis scrolling underneath don't bleed through the label.
    style.textContent = `
      #root { background-color: transparent !important; }
      .sticky {
        background-color: var(--emoji-label-bg, var(--bg-1)) !important;
        -webkit-backdrop-filter: var(--emoji-label-backdrop, none);
        backdrop-filter: var(--emoji-label-backdrop, none);
      }
    `;
    // Keep the native search and skin-tone controls. The drawer supplies the
    // back button in the leading space when the search row is revealed.
    if (docked) style.textContent += `
      #root > .padding-lr:has(.search) {
        display: var(--emoji-search-display, none);
        padding-inline-start: calc(var(--mobile-touch-target) + 8px);
        min-height: var(--mobile-touch-target);
      }
      .search input { font-size: 16px; }
    `;
    el.shadowRoot.appendChild(style);
    return () => { style.remove(); };
  }, [docked]);

  // Focus within the tap that opened search, including on mobile Safari.
  // autoFocus below covers the first lazy mount if the picker is still loading.
  useLayoutEffect(() => {
    if (!docked) return;
    const root = pickerRef.current?.querySelector("em-emoji-picker")?.shadowRoot;
    const input = root?.querySelector<HTMLInputElement>('input[type="search"]');
    if (!input) return;
    if (searching) input.focus({ preventScroll: true });
    else {
      input.blur();
      if (input.value) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  }, [docked, searching]);

  let style: CSSProperties | undefined;
  if (anchored) {
    // Hidden until measured — one frame at the wrong coordinates reads as a flicker.
    style = box
      ? ({ top: box.top, left: box.left, "--emoji-picker-max-h": `${box.maxHeight}px` } as CSSProperties)
      : { visibility: "hidden" };
  } else if (maxHeight) {
    style = { "--emoji-picker-max-h": `${maxHeight}px` } as CSSProperties;
  }

  const content = (
    <div
      className={docked ? "phone-emoji-picker" : `emoji-picker${sheet ? " emoji-picker-sheet" : anchored ? " emoji-picker-anchored" : flipped ? " emoji-picker-flipped" : ""}`}
      ref={pickerRef}
      style={style}
    >
      <Picker
        data={data}
        autoFocus={docked && searching}
        onEmojiSelect={handleEmojiSelect}
        locale={i18n.language === "tr" ? "tr" : "en"}
        // Without this emoji-mart downloads them from a CDN, and shows an empty box until they arrive.
        i18n={i18n.language === "tr" ? turkish : undefined}
        theme={scheme}
        set="native"
        previewPosition="none"
        skinTonePosition="search"
        perLine={8}
        maxFrequentRows={2}
        navPosition="bottom"
        emojiSize={28}
        emojiButtonSize={36}
        dynamicWidth={docked || sheet || undefined}
      />
    </div>
  );

  // Both chat-column variants escape `.chat-area`'s overflow/containment via a body portal. The
  // marker span stays behind so the anchored variant can still find the button it belongs to.
  if (sheet) {
    return createPortal(
      <>
        <div className="picker-backdrop" onClick={onClose} />
        {content}
      </>,
      document.body
    );
  }

  if (anchored) {
    return (
      <>
        <span ref={markerRef} className="picker-marker" aria-hidden="true" />
        {createPortal(content, document.body)}
      </>
    );
  }

  return content;
}

export default EmojiPickerPanel;
