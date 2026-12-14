/**
 * MicControl — mute toggle plus the input device popup.
 * Shows the answered call's mic while one is up, so the icon never claims a state the call is not in.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveMicMuted } from "../../../hooks/useActiveAudio";
import AudioDevicePopup from "../../layout/AudioDevicePopup";
import ControlChevron from "./ControlChevron";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type MicControlProps = {
  variant: VoiceControlVariant;
  onToggleMute: () => void;
  /** The options arrow and its popup; phones reach those through the ⋯ menu instead. */
  showOptions?: boolean;
  tourId?: string;
  locked?: boolean;
};

function MicControl({ variant, onToggleMute, tourId, showOptions = true, locked = false }: MicControlProps) {
  const { t } = useTranslation("voice");
  const isMuted = useActiveMicMuted() || locked;
  const label = locked ? t("serverMuted") : isMuted ? t("unmute") : t("mute");
  const classes = VOICE_CONTROL_CLASSES[variant];
  // State, not a ref: the popup anchors to this element and render may not read a ref.
  const [chevronEl, setChevronEl] = useState<HTMLButtonElement | null>(null);
  const [isPopupOpen, setIsPopupOpen] = useState(false);

  return (
    <div className={classes.group} data-tour={tourId}>
      <button
        type="button"
        className={controlClass(classes.button, classes.off, isMuted)}
        onClick={onToggleMute}
        disabled={locked}
        title={label}
        aria-label={label}
        aria-pressed={isMuted}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          {isMuted ? (
            <path d="M12 1a4 4 0 0 0-4 4v6a4 4 0 0 0 8 0V5a4 4 0 0 0-4-4zM2.7 2.7a1 1 0 0 1 1.4 0l17 17a1 1 0 0 1-1.4 1.4L2.7 4.1a1 1 0 0 1 0-1.4zM6 10a1 1 0 0 0-2 0 8 8 0 0 0 7 7.9V21H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A8 8 0 0 0 20 10a1 1 0 1 0-2 0 6 6 0 0 1-9.7 4.7" />
          ) : (
            <path d="M12 1a4 4 0 0 0-4 4v6a4 4 0 0 0 8 0V5a4 4 0 0 0-4-4zM6 10a1 1 0 0 0-2 0 8 8 0 0 0 7 7.9V21H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A8 8 0 0 0 20 10a1 1 0 1 0-2 0 6 6 0 0 1-12 0z" />
          )}
        </svg>
      </button>
      {showOptions && (
        <ControlChevron
          ref={setChevronEl}
          className={classes.chevron}
          isOpen={isPopupOpen}
          label={t("micOptions")}
          onClick={() => setIsPopupOpen((open) => !open)}
        />
      )}
      {isPopupOpen && chevronEl && (
        <AudioDevicePopup kind="input" anchorEl={chevronEl} onClose={() => setIsPopupOpen(false)} />
      )}
    </div>
  );
}

export default MicControl;
