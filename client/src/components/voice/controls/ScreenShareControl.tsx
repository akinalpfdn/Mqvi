/**
 * ScreenShareControl — share toggle plus the quality popup.
 * A share runs in the browser (getDisplayMedia) or in the native helper (Smooth / Sharp Video); it
 * is one sharing concept, so the button reflects and stops either.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../../stores/voiceStore";
import ScreenShareQualityPopup from "../../layout/ScreenShareQualityPopup";
import ControlChevron from "./ControlChevron";
import { VOICE_CONTROL_CLASSES, controlClass, type MediaOptions, type VoiceControlVariant } from "./voiceControlClasses";

type ScreenShareControlProps = {
  variant: VoiceControlVariant;
  onToggleScreenShare: () => void;
  options?: MediaOptions;
  tourId?: string;
};

function ScreenShareControl({ variant, onToggleScreenShare, tourId, options = "arrow" }: ScreenShareControlProps) {
  const { t } = useTranslation("voice");
  const isStreaming = useVoiceStore((s) => s.isStreaming);
  const isNativeCapturing = useVoiceStore((s) => s.isNativeCapturing);
  const stopNativeCapture = useVoiceStore((s) => s.stopNativeCapture);
  const isSharing = isStreaming || isNativeCapturing;
  const classes = VOICE_CONTROL_CLASSES[variant];
  // State, not a ref: the popup anchors to this element and render may not read a ref.
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const contextMenu = options === "context";
  const label = isSharing ? t("stopScreenShare") : t("screenShare");

  return (
    <div className={classes.group} data-tour={tourId}
      data-tour-caption={tourId && contextMenu ? "voice-share-context" : undefined}>
      <button
        type="button"
        className={controlClass(classes.button, classes.on, isSharing)}
        ref={contextMenu ? setAnchorEl : undefined}
        aria-expanded={contextMenu && variant === "room" ? isPopupOpen : undefined}
        onContextMenu={contextMenu ? (event) => {
          event.preventDefault();
          setIsPopupOpen(true);
        } : undefined}
        onClick={() => {
          setIsPopupOpen(false);
          if (isNativeCapturing) stopNativeCapture();
          else onToggleScreenShare();
        }}
        title={label}
        aria-label={label}
        aria-pressed={isSharing}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <path d="M3 4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6v2H7a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2h-2v-2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H3zm9 4a1 1 0 0 1 1 1v2h2a1 1 0 1 1 0 2h-2v2a1 1 0 1 1-2 0v-2H9a1 1 0 1 1 0-2h2V9a1 1 0 0 1 1-1z" />
        </svg>
      </button>
      {options === "arrow" && (
        <ControlChevron
          ref={setAnchorEl}
          className={classes.chevron}
          isOpen={isPopupOpen}
          label={t("screenShareOptions")}
          onClick={() => setIsPopupOpen((open) => !open)}
        />
      )}
      {isPopupOpen && anchorEl && (
        <ScreenShareQualityPopup anchorEl={anchorEl} onClose={() => setIsPopupOpen(false)} />
      )}
    </div>
  );
}

export default ScreenShareControl;
