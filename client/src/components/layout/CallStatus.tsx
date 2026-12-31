import { useTranslation } from "react-i18next";
import { useMicMissing } from "../../hooks/useActiveAudio";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { formatCallDuration } from "../../utils/formatCallDuration";
import VoiceChannelDuration from "./VoiceChannelDuration";

export function DirectCallStatus() {
  const { t } = useTranslation("voice");
  const ringing = useP2PCallStore((s) => s.activeCall?.status === "ringing");
  const media = useP2PCallStore((s) => s.mediaStatus);
  const seconds = useP2PCallStore((s) => s.callDuration);
  const system = useP2PCallStore((s) => s.systemMuted);
  const isMissing = useMicMissing();
  if (ringing) return t("dialing");
  if (system) return t("systemMuted");
  if (isMissing) return t("micNoAccess");
  if (media === "reconnecting") return t("voiceReconnecting");
  if (media === "connecting") return t("connectingToVoice");
  return <span className="ocb-time">{formatCallDuration(seconds)}</span>;
}

export function RoomStatus({ channelId }: { channelId: string }) {
  const { t } = useTranslation("voice");
  const reconnecting = useVoiceStore((s) => s.voiceReconnectingSince != null);
  const joining = useVoiceStore((s) => !!s.voiceJoinId && !s.voiceJoinAcked);
  const serverMuted = useVoiceStore((s) => s.isServerMuted);
  const serverDeafened = useVoiceStore((s) => s.isServerDeafened);
  const hasTimer = useVoiceStore((s) => !!s.channelTimers[channelId]);
  if (reconnecting) return t("voiceReconnecting");
  if (joining) return t("connectingToVoice");
  if (serverDeafened) return t("serverDeafened");
  if (serverMuted) return t("serverMuted");
  return hasTimer ? <VoiceChannelDuration channelId={channelId} className="ocb-time" /> : t("voiceConnected");
}
