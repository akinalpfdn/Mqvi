/**
 * ScreenShareQualityOptions — the share quality choice. Shown in a popup beside the share button on
 * desktop (ScreenShareQualityPopup) and as a page of the ⋯ sheet on phones.
 */

import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import type { ScreenShareQuality } from "../../stores/voiceStore";
import { isElectron } from "../../utils/constants";

const OPTIONS: { value: ScreenShareQuality; label: string }[] = [
  { value: "720p", label: "720p 30fps" },
  { value: "1080p", label: "1080p 30fps" },
];

type ScreenShareQualityOptionsProps = {
  /** Called once a quality is picked. */
  onPicked?: () => void;
  disabled?: boolean;
  /** The heading is the container's own on phones (the sheet page title). */
  showTitle?: boolean;
};

function ScreenShareQualityOptions({ onPicked, showTitle = true, disabled = false }: ScreenShareQualityOptionsProps) {
  const { t } = useTranslation("settings");
  const quality = useVoiceStore((s) => s.screenShareQuality);
  const setQuality = useVoiceStore((s) => s.setScreenShareQuality);
  const isStreaming = useVoiceStore((s) => s.isStreaming);
  // A browser re-opens its source picker on any restart, so a running web share keeps its quality.
  const isLocked = isStreaming && !isElectron();

  return (
    <div className="adp-section">
      {showTitle && <div className="adp-label">{t("screenShareQuality")}</div>}
      {isLocked && <div className="adp-note">{t("screenShareQualityLocked")}</div>}
      {OPTIONS.map((opt) => (
        <button
          key={opt.value}
          className={`adp-submenu-item${quality === opt.value ? " selected" : ""}`}
          type="button"
          aria-pressed={quality === opt.value}
          disabled={disabled || isLocked}
          onClick={() => {
            setQuality(opt.value);
            onPicked?.();
          }}
        >
          <span className="adp-submenu-label">{opt.label}</span>
          {quality === opt.value && <div className="adp-submenu-check" />}
        </button>
      ))}
    </div>
  );
}

export default ScreenShareQualityOptions;
