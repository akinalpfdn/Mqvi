import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import { P2PCall } from "../../native/callNotifications";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { useAppUpdateStore } from "../../stores/appUpdateStore";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useSpotlightStore } from "../../stores/spotlightStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore } from "../../stores/voiceStore";
import "./FullScreenCalls.css";

// Android grants access to the installed app. Switching accounts must not ask again.
const HANDLED = "mqvi_full_screen_calls_handled";

function handled() {
  try { return localStorage.getItem(HANDLED) === "1"; }
  catch { return true; } // Without persistence, leave the manual entry in Settings.
}

function remember() {
  try { localStorage.setItem(HANDLED, "1"); } catch { /* Still dismiss this window. */ }
}

function useFullScreenAccess() {
  const { t } = useTranslation("settings");
  const [allowed, setAllowed] = useState<boolean>();
  useEffect(() => {
    let current = true;
    void P2PCall.fullScreenAccess().then((result) => {
      if (!current || !result.supported) return;
      if (result.allowed) remember();
      setAllowed(result.allowed);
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

  return { allowed, open, t };
}

/** Re-read after returning from Android settings. The intent has no permission result. */
export function FullScreenCallSetting() {
  const foreground = useAppFocusStore((s) => s.isForeground);
  return foreground ? <AccessRow /> : null;
}

function AccessRow() {
  const { allowed, open, t } = useFullScreenAccess();
  if (allowed === undefined) return null;
  return (
    <div className="vs-section">
      <div className="vs-label">{t("fullScreenCalls")}</div>
      <div className="vs-desc">{t(allowed ? "fullScreenCallsOn" : "fullScreenCallsOff")}</div>
      <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void open()}>
        {t("fullScreenCallsSettings")}
      </button>
    </div>
  );
}

/** Mounted only after Android's normal notification request is granted. */
export function FullScreenCallPrompt() {
  const foreground = useAppFocusStore((s) => s.isForeground);
  const updating = useAppUpdateStore((s) => s.promptVisible);
  const recovering = useE2EEStore((s) => s.showRecoveryPrompt);
  const settings = useSettingsStore((s) => s.isOpen);
  const tour = useSpotlightStore((s) => !!s.tour);
  const inVoice = useVoiceStore((s) => !!s.currentVoiceChannelId);
  const calling = useP2PCallStore((s) => !!(s.incomingCall || s.activeCall || s._adoptCandidate));
  const [dismissed, setDismissed] = useState(handled);

  if (dismissed || !foreground || updating || recovering || settings || tour || inVoice || calling) return null;
  return <AccessDialog dismiss={() => { remember(); setDismissed(true); }} />;
}

function AccessDialog({ dismiss }: { dismiss: () => void }) {
  const { allowed, open, t } = useFullScreenAccess();
  if (allowed !== false || handled()) return null;
  return (
    <MobileBottomSheet expanded isOpen onClose={dismiss}>
      <section className="call-access" role="dialog" aria-modal="true"
        aria-labelledby="call-access-title" aria-describedby="call-access-description"
        onKeyDown={(e) => { if (e.key === "Escape") dismiss(); }}>
        <svg className="call-access-signal" viewBox="0 0 240 96" aria-hidden="true">
          <g fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
            <path opacity=".28" d="M12 47v2m8-6v10m8-15v20m8-12v4M228 47v2m-8-6v10m-8-15v20m-8-12v4" />
            <path opacity=".65" d="M44 39v18m8-26v34m8-23v12m8-8v4M196 39v18m-8-26v34m-8-23v12m-8-8v4" />
          </g>
          <circle cx="120" cy="48" r="44" fill="var(--primary-s)" stroke="var(--primary-m)" />
          <circle cx="120" cy="48" r="33" fill="var(--primary-m)" />
          <g transform="translate(105 33) scale(1.25)" fill="none" stroke="currentColor"
            strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 4v6h6m-6 0 7-7M22 17v3a2 2 0 0 1-2.2 2A20 20 0 0 1 2 4.2 2 2 0 0 1 4 2h3a2 2 0 0 1 2 1.7l.7 2.8a2 2 0 0 1-.5 2.1L8 10a16 16 0 0 0 6 6l1.4-1.3a2 2 0 0 1 2.1-.5l2.8.8A2 2 0 0 1 22 17Z" />
          </g>
        </svg>
        <h2 id="call-access-title">{t("fullScreenCallsTitle")}</h2>
        <p id="call-access-description">{t("fullScreenCallsDescription")}</p>
        <div className="call-access-actions">
          <button type="button" className="settings-btn" onClick={() => { dismiss(); void open(); }}>
            {t("fullScreenCallsAllow")}
          </button>
          <button type="button" className="call-access-later" onClick={dismiss}>
            {t("fullScreenCallsLater")}
          </button>
        </div>
      </section>
    </MobileBottomSheet>
  );
}
