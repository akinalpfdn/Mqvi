/**
 * DMCallButtons — a DM header's voice and video call buttons, the same on a phone and a desktop so a
 * guard added to one cannot be missed on the other. The caller decides whether the party can be
 * called at all (not deleted).
 */

import { useTranslation } from "react-i18next";
import { useCallElsewhere } from "../../stores/callMove";
import { useP2PCallStore } from "../../stores/p2pCallStore";

type DMCallButtonsProps = {
  otherUserId?: string;
  startGroup?: (type: "voice" | "video") => void;
  disabled?: boolean;
  iconSize: number;
  onCall?: () => void;
};

function DMCallButtons({ otherUserId, iconSize, onCall, startGroup, disabled }: DMCallButtonsProps) {
  const { t } = useTranslation("common");
  const elsewhere = useCallElsewhere(startGroup ? undefined : otherUserId);

  function call(type: "voice" | "video") {
    if (startGroup) return startGroup(type);
    if (!otherUserId) return;
    onCall?.();
    useP2PCallStore.getState().initiateCall(otherUserId, type);
  }

  // Already on a call with them from another device: the DM offers to continue it instead (DMCallStrip).
  if (elsewhere) return null;

  return (
    <>
      <button type="button" disabled={disabled} onClick={() => call("voice")} title={t("voiceCall")} aria-label={t("voiceCall")}>
        <svg className="dm-call-icon" width={iconSize} height={iconSize} viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6 19.79 19.79 0 01-3.07-8.67A2 2 0 014.11 2h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" />
        </svg>
      </button>
      <button type="button" disabled={disabled} onClick={() => call("video")} title={t("videoCall")} aria-label={t("videoCall")}>
        <svg className="dm-call-icon" width={iconSize} height={iconSize} viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 10.5l4.72-4.72a.75.75 0 011.28.53v11.38a.75.75 0 01-1.28.53l-4.72-4.72M4.5 18.75h9.75a2.25 2.25 0 002.25-2.25V7.5a2.25 2.25 0 00-2.25-2.25H4.5A2.25 2.25 0 002.25 7.5v9a2.25 2.25 0 002.25 2.25z" />
        </svg>
      </button>
    </>
  );
}

export default DMCallButtons;
