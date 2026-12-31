import { useTranslation } from "react-i18next";
import { useMicMissing } from "../../hooks/useActiveAudio";
import { useMicAccessStore } from "../../stores/micAccessStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { getCapacitorPlatform } from "../../utils/constants";
import { IconMicMuted } from "../shared/Icons";

/** Why the others cannot hear the user, when the reason is the phone and not their own mute. */
export default function SystemCallStatus({ callId }: { callId: string }) {
  const { t } = useTranslation("voice");
  const isShown = useP2PCallStore((s) => s.activeCall?.id === callId);
  const muted = useP2PCallStore((s) => s.systemMuted);
  const isMissing = useMicMissing();
  const { status, allow } = useMicAccessStore();
  if (!isShown || (!muted && !isMissing)) return null;
  // iOS closes an app whose permission changes in the settings.
  const settingsEndCall = status === "denied" && getCapacitorPlatform() === "ios";

  return (
    <div className="system-call-status" role="status">
      <span className="system-call-status-icon" aria-hidden="true"><IconMicMuted /></span>
      <span className="system-call-status-text">
        <span className="system-call-status-title">{isMissing ? t("micNoAccess") : t("systemMuted")}</span>
        <span className="system-call-status-hint">{!isMissing ? t("systemMuteHint") : t(settingsEndCall ? "micNoAccessEndsCall" : "micNoAccessHint")}</span>
      </span>
      {isMissing && (
        <button type="button" className="settings-btn" onClick={() => void allow()}>
          {status === "denied" ? t("micOpenSettings") : t("micAllow")}
        </button>
      )}
    </div>
  );
}
