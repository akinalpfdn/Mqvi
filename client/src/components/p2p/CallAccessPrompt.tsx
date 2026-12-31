import { useState } from "react";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAppUpdateStore } from "../../stores/appUpdateStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useSpotlightStore } from "../../stores/spotlightStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { handled, remember } from "../../hooks/useCallAccess";
import { getCapacitorPlatform } from "../../utils/constants";
import AccessDialog from "./AccessDialog";

/** Android's calls over the lock screen, offered while the signed-in app is idle. A call asks for the microphone itself. */
export function CallAccessPrompt() {
  const foreground = useAppFocusStore((s) => s.isForeground);
  const updating = useAppUpdateStore((s) => s.promptVisible);
  const recovering = useE2EEStore((s) => s.showRecoveryPrompt);
  const settings = useSettingsStore((s) => s.isOpen);
  const tour = useSpotlightStore((s) => !!s.tour);
  const inVoice = useVoiceStore((s) => !!s.currentVoiceChannelId);
  const calling = useP2PCallStore((s) => !!(s.systemRingingCallId || s.incomingCall || s.activeCall || s._adoptCandidate));
  const [dismissed, setDismissed] = useState(handled);

  if (getCapacitorPlatform() !== "android" || dismissed || !foreground || updating || recovering || settings || tour || inVoice || calling) return null;
  return <AccessDialog dismiss={() => { remember(); setDismissed(true); }} />;
}
