import { useEffect } from "react";
import i18n from "../i18n";
import { P2PCall } from "../native/callNotifications";
import { isAppInForeground, useAppFocusStore } from "../stores/appFocusStore";
import { useAuthStore } from "../stores/authStore";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useToastStore } from "../stores/toastStore";
import { useVoiceStore } from "../stores/voiceStore";
import { getCapacitorPlatform, SERVER_URL } from "../utils/constants";

/** A CallKit callback is a new outgoing DM. Wait for a confirmed session and a ready socket. */
export function useCallRedial(connected: boolean) {
  const ios = getCapacitorPlatform() === "ios";
  const foreground = useAppFocusStore((s) => ios && s.isForeground);
  const account = useAuthStore((s) => ios && s.isSessionConfirmed ? s.user?.id : undefined);

  useEffect(() => {
    if (!connected || !foreground || !account) return;
    let disposed = false;
    const take = async () => {
      if (disposed) return;
      const request = await P2PCall.takeRedial({ account, server: SERVER_URL });
      const auth = useAuthStore.getState();
      if (!request.status || disposed || !isAppInForeground() || !auth.isSessionConfirmed || auth.user?.id !== account) return;
      const calls = useP2PCallStore.getState();
      if (request.status === "microphone") {
        useToastStore.getState().addToast("error", i18n.t("settings:callMicError"));
        return;
      }
      if (request.status !== "ready" || !request.peer || request.peer === account ||
          calls.activeCall || calls.incomingCall || calls.systemRingingCallId || calls._adoptCandidate ||
          useVoiceStore.getState().currentVoiceChannelId ||
          !calls.initiateCall(request.peer, request.video ? "video" : "voice")) {
        useToastStore.getState().addToast("error", i18n.t("common:callFailed"));
      }
    };
    // Listen before draining the single native slot so launch and resume cannot lose a tap.
    const drain = () => { void take().catch(() => console.error("[CallKit] Could not read callback")); };
    const listener = P2PCall.addListener("redial", drain);
    void listener.then(drain).catch(() => console.error("[CallKit] Could not listen for callbacks"));
    return () => {
      disposed = true;
      void listener.then((handle) => handle.remove()).catch(() => {});
    };
  }, [account, connected, foreground]);
}
