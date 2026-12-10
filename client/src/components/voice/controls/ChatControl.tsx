/**
 * ChatControl — opens and closes the voice channel's chat beside the room. The DM call's row uses
 * it to open the DM, under its own label.
 */

import { useTranslation } from "react-i18next";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type ChatControlProps = {
  variant: VoiceControlVariant;
  isOpen: boolean;
  onToggle: () => void;
  /** Overrides the voice chat's show/hide label. */
  label?: string;
};

function ChatControl({ variant, isOpen, onToggle, label: labelOverride }: ChatControlProps) {
  const { t } = useTranslation("voice");
  const classes = VOICE_CONTROL_CLASSES[variant];
  const label = labelOverride ?? (isOpen ? t("chatHide") : t("chatShow"));

  return (
    <button
      type="button"
      className={controlClass(classes.button, classes.on, isOpen)}
      onClick={onToggle}
      title={label}
      aria-label={label}
      aria-pressed={isOpen}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
    </button>
  );
}

export default ChatControl;
