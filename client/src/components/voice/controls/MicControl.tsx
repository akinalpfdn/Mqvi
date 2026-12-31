/**
 * MicControl — mute toggle plus the input device popup.
 * Shows the answered call's mic while one is up, so the icon never claims a state the call is not in.
 */

import MediaToggleIcon from "./MediaToggleIcon";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveMicMuted, useMicMissing } from "../../../hooks/useActiveAudio";
import { useP2PCallStore } from "../../../stores/p2pCallStore";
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
  const system = useP2PCallStore((s) => s.systemMuted);
  const isMissing = useMicMissing();
  const label = system ? t("systemMuted") : isMissing ? t("micNoAccess")
    : locked ? t("serverMuted") : isMuted ? t("unmute") : t("mute");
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
        disabled={locked || !!system}
        title={label}
        aria-label={label}
        aria-pressed={isMuted}
      >
        <MediaToggleIcon kind="mic" off={isMuted} />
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
