/**
 * DeafenControl — deafen toggle plus the output device popup.
 */

import MediaToggleIcon from "./MediaToggleIcon";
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
        <MediaToggleIcon kind="headphones" off={isDeafened} />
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
