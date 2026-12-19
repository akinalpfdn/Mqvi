import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { P2PCall } from "../native/callNotifications";
import { useToastStore } from "../stores/toastStore";
import { getCapacitorPlatform } from "../utils/constants";

const microphone = () => getCapacitorPlatform() === "ios";
const handledKey = () => microphone() ? "mqvi_call_microphone_handled" : "mqvi_full_screen_calls_handled";

export function handled() {
  try { return localStorage.getItem(handledKey()) === "1"; }
  catch { return true; }
}

export function remember() {
  try { localStorage.setItem(handledKey(), "1"); } catch { /* Still dismiss this window. */ }
}

type Access = "granted" | "prompt" | "denied";

export function useCallAccess() {
  const { t } = useTranslation("settings");
  const [status, setStatus] = useState<Access>();
  const ios = microphone();
  useEffect(() => {
    let current = true;
    if (ios) {
      void P2PCall.microphoneAccess().then(({ status }) => {
        if (current) setStatus(status);
      }).catch(() => { /* Older native shell. */ });
    } else {
      void P2PCall.fullScreenAccess().then((result) => {
        if (!current || !result.supported) return;
        if (result.allowed) remember();
        setStatus(result.allowed ? "granted" : "denied");
      }).catch(() => { /* No special access on older Android versions. */ });
    }
    return () => { current = false; };
  }, [ios]);

  const prompt = ios && status === "prompt";
  async function open() {
    try {
      if (prompt) {
        const result = await P2PCall.microphoneAccess({ request: true });
        setStatus(result.status);
      } else if (ios) await P2PCall.openMicrophoneSettings();
      else await P2PCall.openFullScreenSettings();
    } catch {
      useToastStore.getState().addToast("error", t(ios ? "callMicError" : "fullScreenCallsError"));
    }
  }

  return { ios, prompt, status, open, t };
}
