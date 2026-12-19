import { useTranslation } from "react-i18next";
import { useP2PCallStore } from "../../stores/p2pCallStore";

export default function SystemCallStatus({ callId }: { callId: string }) {
  const { t } = useTranslation("voice");
  const muted = useP2PCallStore((s) => s.activeCall?.id === callId && s.systemMuted);
  if (!muted) return null;

  return (
    <div className="voice-connection-status system-call-status" role="status">
      <span className="voice-connection-text">{t("systemMuteHint")}</span>
    </div>
  );
}
