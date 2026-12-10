import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import ScreenShareQualityOptions from "./ScreenShareQualityOptions";

/** Minimal popup for screen share quality selection (ScreenShareQualityOptions above the anchor). */
function ScreenShareQualityPopup({
  anchorEl,
  onClose,
}: {
  anchorEl: HTMLElement;
  onClose: () => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);

  const rect = anchorEl.getBoundingClientRect();
  const top = rect.top - 6;
  const left = rect.left;

  // Close on outside click (ignore anchor — chevron toggles itself)
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (anchorEl.contains(target)) return;
      onClose();
    }
    // Cancel on cleanup — otherwise StrictMode's mount-time setup→cleanup→setup
    // leaks a listener (rAF fires after cleanup) that later closes the popup.
    const rafId = requestAnimationFrame(() => document.addEventListener("mousedown", handleClick));
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [onClose, anchorEl]);

  // Close on Escape
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  return createPortal(
    <div
      ref={popupRef}
      className="adp-popup"
      style={{ top, left, transform: "translateY(-100%)" }}
    >
      <ScreenShareQualityOptions onPicked={onClose} />
    </div>,
    document.body
  );
}

export default ScreenShareQualityPopup;
