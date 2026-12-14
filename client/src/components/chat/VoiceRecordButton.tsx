/**
 * VoiceRecordButton — hold-to-record mic button (WhatsApp-style).
 *
 * Hold to record; drag up to lock hands-free, or left on phones to discard on release. Releasing a
 * non-locked hold stages the clip in the composer as a pending attachment — it
 * is NOT sent until the user presses Enter / send (a staged clip is removable
 * via the normal file preview). Uses Pointer Events so mouse + touch (mobile)
 * share one code path.
 */

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceRecorder } from "../../hooks/useVoiceRecorder";
import VoiceWaveform from "./VoiceWaveform";

type VoiceRecordButtonProps = {
  onRecorded: (file: File) => void;
  disabled?: boolean;
  phone?: boolean;
};

const PHONE_LOCK_THRESHOLD = 100;
const DESKTOP_LOCK_THRESHOLD = 60;
const CANCEL_THRESHOLD = 85;
const MIN_MS = 500; // discard accidental taps shorter than this
const MAX_MS = 5 * 60 * 1000; // auto-finish a long/locked recording (5 min)

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function MicrophoneIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
      <line x1="8" y1="23" x2="16" y2="23" />
    </svg>
  );
}

function paintDrag(node: HTMLDivElement | null, left: number, up: number) {
  if (!node) return;
  const slide = Math.min(1, left / CANCEL_THRESHOLD);
  const lift = Math.min(1, up / PHONE_LOCK_THRESHOLD);
  node.style.setProperty("--rec-x", `${-Math.min(92, left * .92)}px`);
  node.style.setProperty("--rec-slide", String(slide));
  node.style.setProperty("--rec-lift", String(lift));
}

function VoiceRecordButton({ onRecorded, disabled, phone = false }: VoiceRecordButtonProps) {
  const { t } = useTranslation("chat");
  const { state, elapsedMs, levels, start, stop, cancel } = useVoiceRecorder();
  const [starting, setStarting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [cancelReady, setCancelReady] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  const drag = useRef({ left: 0, up: 0 });

  const holdingRef = useRef(false);
  const lockedRef = useRef(false);
  const startedRef = useRef(false);
  const pendingStageRef = useRef(false);
  const recStartRef = useRef(0);
  const finishingRef = useRef(false);
  /** A hold is in progress, from the press until it is staged or dropped. A ref, not `recording`:
   *  a second press can land before the first one's live state has rendered. */
  const busyRef = useRef(false);
  /** Bumped by each press; a start that resolves for an older press touches nothing. */
  const holdSeqRef = useRef(0);

  const recording = state === "recording";
  const showActions = recording && locked;

  // The first movement can precede permission and the overlay's first paint.
  useLayoutEffect(() => {
    if (phone && recording) paintDrag(overlay.current, drag.current.left, drag.current.up);
  }, [phone, recording]);

  const detachHoldRef = useRef<(() => void) | null>(null);
  const detachHold = useCallback(() => {
    detachHoldRef.current?.();
    detachHoldRef.current = null;
  }, []);

  useEffect(() => () => {
    holdSeqRef.current++;
    detachHold();
  }, [detachHold]);

  const reset = useCallback(() => {
    drag.current = { left: 0, up: 0 };
    setStarting(false);
    setCancelReady(false);
    holdingRef.current = false;
    lockedRef.current = false;
    startedRef.current = false;
    pendingStageRef.current = false;
    finishingRef.current = false;
    busyRef.current = false;
    setLocked(false);
  }, []);

  const finishStage = useCallback(async () => {
    if (finishingRef.current) return; // ignore re-entrant finish (auto-finish tick / double "Done")
    detachHold();
    const hold = holdSeqRef.current;
    finishingRef.current = true;
    const tooShort = Date.now() - recStartRef.current < MIN_MS;
    const file = await stop();
    if (hold !== holdSeqRef.current) return;
    reset();
    if (file && !tooShort) onRecorded(file);
  }, [stop, onRecorded, reset, detachHold]);

  const doCancel = useCallback(() => {
    if (finishingRef.current) return;
    detachHold();
    holdSeqRef.current++;
    cancel();
    reset();
  }, [cancel, reset, detachHold]);

  // Auto-finish (stage) a recording that hits the max duration — prevents a
  // locked-and-forgotten recording from running indefinitely.
  const finishAtLimit = useEffectEvent(finishStage);
  useEffect(() => {
    if (recording && elapsedMs >= MAX_MS) {
      void finishAtLimit();
    }
  }, [recording, elapsedMs]);

  /** The finger lifted: stage the clip, unless the hold was locked. */
  const release = useCallback(() => {
    detachHold();
    // Never start a hands-free phone recording after the finger has already lifted.
    if (phone && !startedRef.current) return doCancel();
    if (lockedRef.current) return; // locked — use overlay buttons
    if (drag.current.left >= CANCEL_THRESHOLD) return doCancel();
    if (!holdingRef.current) return;
    holdingRef.current = false;
    if (!startedRef.current) {
      pendingStageRef.current = true; // start still resolving; stage when it does
      return;
    }
    void finishStage();
  }, [detachHold, finishStage, phone, doCancel]);

  const abandon = useCallback(() => {
    detachHold();
    if (holdingRef.current && (!lockedRef.current || (phone && !startedRef.current))) doCancel();
  }, [detachHold, doCancel, phone]);

  const onPointerDown = useCallback(
    async (e: React.PointerEvent) => {
      if (disabled || recording || busyRef.current) return;
      e.preventDefault();
      busyRef.current = true;
      if (phone) setStarting(true);
      const hold = ++holdSeqRef.current;
      const { clientX: startX, clientY: startY, pointerId } = e;
      holdingRef.current = true;
      lockedRef.current = false;
      pendingStageRef.current = false;
      startedRef.current = false;
      setLocked(false);
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* capture unsupported — the window listeners below still see the gesture */
      }

      // The hold ends wherever the finger lifts. iOS can hand a long press to another
      // element (or to text selection) mid-hold, and the button would never hear it end.
      detachHold();
      const track = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId || lockedRef.current) return;
        const dx = startX - ev.clientX;
        const dy = startY - ev.clientY;
        const vertical = !phone || dy > Math.abs(dx);
        if (vertical && dy >= (phone ? PHONE_LOCK_THRESHOLD : DESKTOP_LOCK_THRESHOLD)) {
          lockedRef.current = true;
          setLocked(true);
          return;
        }
        if (!phone) return;
        const left = vertical ? 0 : Math.max(0, dx);
        const up = vertical ? Math.max(0, dy) : 0;
        if ((left >= CANCEL_THRESHOLD) !== (drag.current.left >= CANCEL_THRESHOLD)) {
          setCancelReady(left >= CANCEL_THRESHOLD);
        }
        drag.current.left = left;
        drag.current.up = up;
        paintDrag(overlay.current, left, up);
      };
      // Commit the last displayed gesture. A lift alone must not trigger a lock.
      const onUp = (ev: PointerEvent) => ev.pointerId === pointerId && release();
      const onCancel = (ev: PointerEvent) => ev.pointerId === pointerId && abandon();
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onCancel, true);
      window.addEventListener("pointermove", track, true);
      if (phone) window.addEventListener("lostpointercapture", onCancel, true);
      detachHoldRef.current = () => {
        window.removeEventListener("pointerup", onUp, true);
        window.removeEventListener("pointercancel", onCancel, true);
        window.removeEventListener("pointermove", track, true);
        if (phone) window.removeEventListener("lostpointercapture", onCancel, true);
      };

      const ok = await start();
      // A newer press owns the refs and listeners now (this one was dropped and the user pressed
      // again); its own start aborted this one.
      if (hold !== holdSeqRef.current) return;
      if (!ok) {
        detachHold();
        reset();
        return;
      }
      startedRef.current = true;
      setStarting(false);
      recStartRef.current = Date.now();
      // Released before the recorder finished starting → stage now (or discard if too short).
      if (pendingStageRef.current) {
        pendingStageRef.current = false;
        void finishStage();
      }
    },
    [disabled, recording, start, reset, finishStage, detachHold, release, abandon, phone]
  );

  return (
    <>
      <button
        type="button"
        className="input-action-btn voice-rec-btn"
        title={t("voiceMessageHold")}
        disabled={disabled}
        onPointerDown={onPointerDown}
      >
        {!phone && <MicrophoneIcon />}
      </button>

      {(recording || starting) && (
        <div
          ref={overlay}
          className={`voice-rec-overlay${showActions ? " locked" : ""}`}
          data-cancel={(cancelReady && !locked) || undefined}
        >
          {recording && <>
            <span className="voice-rec-dot" />
            <span className="voice-rec-time">{formatElapsed(elapsedMs)}</span>
            {levels.length > 0 && <VoiceWaveform peaks={levels} />}
          </>}
          {showActions ? (
            <div className="voice-rec-actions">
              <button type="button" className="voice-rec-cancel" onClick={doCancel} aria-label={t("voiceMessageCancel")}>
                {phone ? (
                  <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
                  </svg>
                ) : t("voiceMessageCancel")}
              </button>
              <button type="button" className="voice-rec-done" onClick={() => void finishStage()} aria-label={t("voiceMessageDone")}>
                {phone ? (
                  <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m4 12 5 5L20 6" />
                  </svg>
                ) : t("voiceMessageDone")}
              </button>
            </div>
          ) : (
            <>
              {phone ? (
                <>
                  <span className="voice-rec-hint" role="status">
                    {cancelReady ? t("voiceMessageRelease") : <><span aria-hidden="true">← </span>{t("voiceMessageCancel")}</>}
                  </span>
                  <span className="voice-rec-mic" aria-hidden="true"><MicrophoneIcon /></span>
                </>
              ) : <span className="voice-rec-hint">{t("voiceMessageLockHint")}</span>}
              {/* Where to slide: sits above the mic, under the thumb's path. */}
              <span className="voice-rec-lock" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 15l6-6 6 6" />
                </svg>
              </span>
            </>
          )}
        </div>
      )}
    </>
  );
}

export default VoiceRecordButton;
