/**
 * EndCallControl — leaves the voice channel.
 */

import { useTranslation } from "react-i18next";
import { VOICE_CONTROL_CLASSES, type VoiceControlVariant } from "./voiceControlClasses";

type EndCallControlProps = {
  variant: VoiceControlVariant;
  onDisconnect: () => void;
  tourId?: string;
};

function EndCallControl({ variant, onDisconnect, tourId }: EndCallControlProps) {
  const { t } = useTranslation("voice");

  return (
    <button
      type="button"
      className={VOICE_CONTROL_CLASSES[variant].end}
      onClick={onDisconnect}
      data-tour={tourId}
      title={t("endCall")}
      aria-label={t("endCall")}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 8c-3.5 0-6.6 1.1-9 3a1 1 0 0 0 0 1.4l2.5 2.5a1 1 0 0 0 1.2.1c.8-.5 1.7-.9 2.7-1.1a1 1 0 0 0 .8-1v-2.8c.6-.1 1.2-.1 1.8-.1s1.2 0 1.8.1v2.8a1 1 0 0 0 .8 1c1 .2 1.9.6 2.7 1.1a1 1 0 0 0 1.2-.1L21 12.4a1 1 0 0 0 0-1.4c-2.4-1.9-5.5-3-9-3z" />
      </svg>
    </button>
  );
}

export default EndCallControl;
