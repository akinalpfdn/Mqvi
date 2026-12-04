import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import type { ScreenShareQuality } from "../../stores/voiceStore";
import { isElectron } from "../../utils/constants";

/** Minimal popup for screen share quality selection. */
function ScreenShareQualityPopup({
  anchorEl,
  onClose,
}: {
  anchorEl: HTMLElement;
  onClose: () => void;
}) {
  const { t } = useTranslation("settings");
  const quality = useVoiceStore((s) => s.screenShareQuality);
  const setQuality = useVoiceStore((s) => s.setScreenShareQuality);
  const isStreaming = useVoiceStore((s) => s.isStreaming);
  // A browser re-opens its source picker on any restart, so a running web share keeps its quality.
  const isLocked = isStreaming && !isElectron();
  const popupRef = useRef<HTMLDivElement>(null);

  const rect = anchorEl.getBoundingClientRect();
  const top = rect.top - 6;
  const left = rect.left;

  const options: { value: ScreenShareQuality; label: string }[] = [
    { value: "720p", label: "720p 30fps" },
    { value: "1080p", label: "1080p 30fps" },
  ];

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
      <div className="adp-section">
        <div className="adp-label">{t("screenShareQuality")}</div>
        {isLocked && <div className="adp-note">{t("screenShareQualityLocked")}</div>}
        {options.map((opt) => (
          <button
            key={opt.value}
            className={`adp-submenu-item${quality === opt.value ? " selected" : ""}`}
            disabled={isLocked}
            onClick={() => { setQuality(opt.value); onClose(); }}
          >
            <span className="adp-submenu-label">{opt.label}</span>
            {quality === opt.value && <div className="adp-submenu-check" />}
          </button>
        ))}
      </div>
    </div>,
    document.body
  );
}

export default ScreenShareQualityPopup;
