/**
 * IncomingCallOverlay — Incoming call notification overlay.
 *
 * Mounted at AppLayout level, visible when incomingCall !== null.
 * 30s timeout auto-declines (handled in useP2PCall hook).
 */

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useAuthStore } from "../../stores/authStore";
import { useAppFocusStore } from "../../stores/appFocusStore";
import { asksForMicItself, useMicAccessStore } from "../../stores/micAccessStore";
import { decideAndroidRing, silenceAndroidCallRing } from "../../native/callNotifications";
import { getCapacitorPlatform } from "../../utils/constants";
import Avatar from "../shared/Avatar";
import { OWN_SCREEN_WAIT_MS, showsOwnIncomingScreen } from "./ownIncomingScreen";

/**
 * Plays a ringtone via Web Audio API oscillators (440Hz + 554Hz, 1s on / 1s off).
 * Returns a stop function to call when the overlay closes.
 */
async function playRingtone(): Promise<() => void> {
  try {
    const ctx = new AudioContext();

    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    const gainNode = ctx.createGain();
    gainNode.gain.value = 0.15;
    gainNode.connect(ctx.destination);

    let isPlaying = true;
    let osc1: OscillatorNode | null = null;
    let osc2: OscillatorNode | null = null;
    let timeout: ReturnType<typeof setTimeout>;

    function ring() {
      if (!isPlaying) return;

      osc1 = ctx.createOscillator();
      osc2 = ctx.createOscillator();
      osc1.frequency.value = 440;
      osc2.frequency.value = 554;
      osc1.connect(gainNode);
      osc2.connect(gainNode);
      osc1.start();
      osc2.start();

      timeout = setTimeout(() => {
        osc1?.stop();
        osc2?.stop();
        timeout = setTimeout(ring, 1000);
      }, 1000);
    }

    ring();

    return () => {
      isPlaying = false;
      clearTimeout(timeout);
      osc1?.stop();
      osc2?.stop();
      ctx.close();
    };
  } catch {
    return () => {};
  }
}

function IncomingCallOverlay() {
  const { t } = useTranslation("common");
  const incomingCall = useP2PCallStore((s) => s.incomingCall);
  const systemRingingCallId = useP2PCallStore((s) => s.systemRingingCallId);
  const ringDecision = useP2PCallStore((s) => s.ringDecision);
  const acceptCall = useP2PCallStore((s) => s.acceptCall);
  const declineCall = useP2PCallStore((s) => s.declineCall);
  const currentUserId = useAuthStore((s) => s.user?.id);
  const stopRingtoneRef = useRef<(() => void) | null>(null);
  /** The call whose answer waits for the user's word on the microphone. */
  const askingForRef = useRef<string | null>(null);
  const isIOS = getCapacitorPlatform() === "ios";
  // The call an iOS app stopped waiting on (see showsOwnIncomingScreen).
  const [waitedOutCallId, setWaitedOutCallId] = useState<string | null>(null);
  const incomingCallId = incomingCall?.id ?? null;

  useEffect(() => {
    if (!isIOS || !incomingCallId) return;
    const timer = setTimeout(() => setWaitedOutCallId(incomingCallId), OWN_SCREEN_WAIT_MS);
    return () => clearTimeout(timer);
  }, [isIOS, incomingCallId]);

  const visible =
    !!incomingCall &&
    showsOwnIncomingScreen({
      isIOS,
      callId: incomingCall.id,
      systemRingingCallId,
      ringDecision,
      waitedOut: waitedOutCallId === incomingCall.id,
    });

  const receiverCallId = visible && currentUserId && incomingCall?.caller_id !== currentUserId
    ? incomingCallId : null;

  useEffect(() => {
    if (receiverCallId) void useMicAccessStore.getState().refresh();
  }, [receiverCallId]);

  useEffect(() => {
    if (!receiverCallId) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    function ring(id: string) {
      silenceAndroidCallRing(id);
      // Shown on iOS only when CallKit does not ring this call here, so this is the only ring.
      playRingtone().then((stop) => {
        if (cancelled) {
          stop();
        } else {
          stopRingtoneRef.current = stop;
        }
      });
    }

    // A socket can deliver the overlay behind the lock screen. Let the notification
    // own the ring until the page really comes forward, then hand off exactly once.
    if (getCapacitorPlatform() === "android" && !useAppFocusStore.getState().isForeground) {
      unsubscribe = useAppFocusStore.subscribe(({ isForeground }) => {
        if (!isForeground) return;
        unsubscribe?.();
        ring(receiverCallId);
      });
    } else {
      ring(receiverCallId);
    }

    return () => {
      unsubscribe?.();
      cancelled = true;
      if (stopRingtoneRef.current) {
        stopRingtoneRef.current();
        stopRingtoneRef.current = null;
      }
    };
  }, [receiverCallId]);

  if (!incomingCall || !currentUserId || !visible) return null;

  // Only show to receiver
  if (incomingCall.caller_id === currentUserId) return null;

  const callerName = incomingCall.caller_display_name ?? incomingCall.caller_username;
  const isVideo = incomingCall.call_type === "video";

  function answer(callId: string) {
    if (useP2PCallStore.getState().incomingCall?.id !== callId) return;
    decideAndroidRing(callId, true);
    acceptCall(callId);
  }

  // The caller keeps hearing the ring until the user decided about the microphone. Refused, it is answered all the same.
  async function handleAccept() {
    if (!incomingCallId || askingForRef.current === incomingCallId) return;
    const { status, askForCall } = useMicAccessStore.getState();
    if (!asksForMicItself() || status === "granted") return answer(incomingCallId);
    askingForRef.current = incomingCallId;
    await askForCall(incomingCallId, isVideo);
    askingForRef.current = null;
    answer(incomingCallId);
  }

  function handleDecline() {
    if (!incomingCallId || useP2PCallStore.getState().incomingCall?.id !== incomingCallId) return;
    decideAndroidRing(incomingCallId, false);
    declineCall(incomingCallId);
  }

  return (
    <div key={incomingCall.id} className="ico-overlay" role="dialog" aria-label={callerName}>
      <div className="ico-card">
        <div className="ico-avatar-wrap">
          <Avatar
            name={callerName}
            avatarUrl={incomingCall.caller_avatar ?? undefined}
            size={72}
            isCircle
          />
          <div className="ico-pulse-ring" />
        </div>

        <div className="ico-info">
          <span className="ico-caller-name">{callerName}</span>
          <span className="ico-call-type">
            {isVideo ? t("incomingVideoCall") : t("incomingCall")}
          </span>
        </div>

        <div className="ico-actions">
          <button className="ico-btn ico-btn-decline" onClick={handleDecline} aria-label={t("declineCall")} title={t("declineCall")}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.956.956 0 0 1-.29-.7c0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.67-1.85a1 1 0 0 1-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
            </svg>
          </button>
          <button className="ico-btn ico-btn-accept" onClick={handleAccept} aria-label={t("acceptCall")} title={t("acceptCall")}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
              <path d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.977.977 0 0 0-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

export default IncomingCallOverlay;
