import { useTranslation } from "react-i18next";
import { continueCallHere, useCallElsewhere, useCallMove } from "../../stores/callMove";
import CallStrip from "./CallStrip";

/** Above a DM whose call runs on another of the user's devices. */
export default function DMCallStrip({ otherUserId, onContinue }: { otherUserId?: string; onContinue?: () => void }) {
  const { t } = useTranslation("dm");
  const call = useCallElsewhere(otherUserId);
  const pending = useCallMove((s) => s.pending);
  if (!call) return null;
  const isVideo = call.call_type === "video";
  return (
    <CallStrip isVideo={isVideo} title={t(isVideo ? "chat:callVideo" : "chat:callVoice")} detail={t("callOnOtherDevice")}
      action={t("continueCall")} actionHint={t("continueCallHere")} disabled={pending}
      onAction={() => { onContinue?.(); void continueCallHere(call); }} />
  );
}
