import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { P2PCall } from "../native/callNotifications";
import { useToastStore } from "../stores/toastStore";

const HANDLED_KEY = "mqvi_full_screen_calls_handled";

export function handled() {
  try { return localStorage.getItem(HANDLED_KEY) === "1"; }
  catch { return true; }
}

export function remember() {
  try { localStorage.setItem(HANDLED_KEY, "1"); } catch { /* Still dismiss this window. */ }
}

/** Android's special access for calls over the lock screen. */
export function useCallAccess() {
  const { t } = useTranslation("settings");
  const [isAllowed, setIsAllowed] = useState<boolean>();
  useEffect(() => {
    let current = true;
    void P2PCall.fullScreenAccess().then((result) => {
      if (!current || !result.supported) return;
      if (result.allowed) remember();
      setIsAllowed(result.allowed);
    }).catch(() => { /* No special access on older Android versions. */ });
    return () => { current = false; };
  }, []);

  async function open() {
    try {
      await P2PCall.openFullScreenSettings();
    } catch {
      useToastStore.getState().addToast("error", t("fullScreenCallsError"));
    }
  }

  return { isAllowed, open, t };
}
