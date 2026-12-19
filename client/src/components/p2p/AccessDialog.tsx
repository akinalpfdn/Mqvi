import MobileBottomSheet from "../shared/MobileBottomSheet";
import { handled, useCallAccess } from "../../hooks/useCallAccess";
import "./FullScreenCalls.css";

export default function AccessDialog({ dismiss }: { dismiss: () => void }) {
  const { ios, prompt, status, open, t } = useCallAccess();
  if (!status || status === "granted" || handled()) return null;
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
        <h2 id="call-access-title">{t(ios ? "callMicTitle" : "fullScreenCallsTitle")}</h2>
        <p id="call-access-description">{t(ios ? (prompt ? "callMicDescription" : "callMicDenied") : "fullScreenCallsDescription")}</p>
        <div className="call-access-actions">
          <button type="button" className="settings-btn" onClick={() => { if (!prompt) dismiss(); void open(); }}>
            {t(ios ? (prompt ? "callMicContinue" : "callMicSettings") : "fullScreenCallsAllow")}
          </button>
          {!prompt && <button type="button" className="call-access-later" onClick={dismiss}>
            {t("fullScreenCallsLater")}
          </button>}
        </div>
      </section>
    </MobileBottomSheet>
  );
}
