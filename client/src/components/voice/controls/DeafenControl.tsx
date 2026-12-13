/**
 * DeafenControl — deafen toggle plus the output device popup.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveDeafened } from "../../../hooks/useActiveAudio";
import AudioDevicePopup from "../../layout/AudioDevicePopup";
import ControlChevron from "./ControlChevron";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type DeafenControlProps = {
  variant: VoiceControlVariant;
  onToggleDeafen: () => void;
  /** The options arrow and its popup; phones reach those through the ⋯ menu instead. */
  showOptions?: boolean;
  tourId?: string;
  locked?: boolean;
};

function DeafenControl({ variant, onToggleDeafen, tourId, showOptions = true, locked = false }: DeafenControlProps) {
  const { t } = useTranslation("voice");
  const isDeafened = useActiveDeafened() || locked;
  const label = locked ? t("serverDeafened") : isDeafened ? t("undeafen") : t("deafen");
  const classes = VOICE_CONTROL_CLASSES[variant];
  // State, not a ref: the popup anchors to this element and render may not read a ref.
  const [chevronEl, setChevronEl] = useState<HTMLButtonElement | null>(null);
  const [isPopupOpen, setIsPopupOpen] = useState(false);

  return (
    <div className={classes.group} data-tour={tourId}>
      <button
        type="button"
        className={controlClass(classes.button, classes.off, isDeafened)}
        onClick={onToggleDeafen}
        disabled={locked}
        title={label}
        aria-label={label}
        aria-pressed={isDeafened}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          {isDeafened ? (
            <path d="M3 12a9 9 0 0 1 18 0v5a4 4 0 0 1-4 4h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3v-1a7 7 0 0 0-14 0v1h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a4 4 0 0 1-4-4v-5zM2.7 2.7a1 1 0 0 1 1.4 0l17 17a1 1 0 0 1-1.4 1.4L2.7 4.1a1 1 0 0 1 0-1.4z" />
          ) : (
            <path d="M3 12a9 9 0 0 1 18 0v5a4 4 0 0 1-4 4h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3v-1a7 7 0 0 0-14 0v1h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a4 4 0 0 1-4-4v-5z" />
          )}
        </svg>
      </button>
      {showOptions && (
        <ControlChevron
          ref={setChevronEl}
          className={classes.chevron}
          isOpen={isPopupOpen}
          label={t("outputOptions")}
          onClick={() => setIsPopupOpen((open) => !open)}
        />
      )}
      {isPopupOpen && chevronEl && (
        <AudioDevicePopup kind="output" anchorEl={chevronEl} onClose={() => setIsPopupOpen(false)} />
      )}
    </div>
  );
}

export default DeafenControl;
