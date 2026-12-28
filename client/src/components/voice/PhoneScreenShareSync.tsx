/**
 * PhoneScreenShareSync — the phone's screen share, on Android and iOS. Renders nothing.
 *
 * The share itself is native: the ScreenShare plugin publishes it in its own LiveKit room as `{id}_ss`
 * (MediaProjection on Android, ReplayKit on iOS). This side gets that room's token, starts and stops
 * the plugin with isStreaming, and tells the server whether the share is live. It cannot live in
 * VoiceStateManager: the call's participant never shows this share, and on iOS the call runs natively
 * and VoiceStateManager is not mounted at all.
 *
 * Mounted for as long as there is a channel or a call, a call's reconnects included: a drop turns
 * isStreaming off, and the capture has to be stopped then.
 */

import { useCallback, useEffect, useRef } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { startPhoneShare } from "../../utils/phoneShare";
import {
  isNativeCallShareActive,
  stopNativeScreenShare,
  onNativeScreenShareStopped,
  onNativeScreenShareStartedBySystem,
} from "../../utils/nativePlugins";
import { isStartFailureWorthReporting } from "../../utils/shareStartFailure";
import { announceShare, reportShareStoppedItself } from "../../utils/sharePresence";

function PhoneScreenShareSync() {
  const isStreaming = useVoiceStore((s) => s.isStreaming);
  /** Tells the server, once per change, whether the share is on the wire (the plugin's start resolved). */
  const announcedRef = useRef(false);
  const announce = useCallback((isLive: boolean) => {
    if (announcedRef.current === isLive) return;
    announcedRef.current = isLive;
    announceShare(isLive);
  }, []);
  const publishedAtRef = useRef<number | null>(null);
  // Acts on changes only: a share already wanted at mount is not this instance's to start.
  const appliedRef = useRef(isStreaming);

  useEffect(() => {
    if (appliedRef.current === isStreaming) return;
    appliedRef.current = isStreaming;

    let cancelled = false;
    const isCancelled = () => cancelled;

    if (isStreaming) {
      void start(isCancelled);
    } else {
      publishedAtRef.current = null;
      stopNativeScreenShare().catch((err: unknown) => {
        console.error("[PhoneScreenShareSync] Failed to stop the screen share:", err);
      });
      announce(false);
    }

    async function start(isCancelled: () => boolean) {
      try {
        const isLive = await startPhoneShare(isCancelled);
        if (!isLive) return;
        if (isCancelled()) {
          // Stopped, or the call left, while the system prompt was up: the stop found no room yet.
          if (!useVoiceStore.getState().isStreaming) await stopNativeScreenShare();
          return;
        }
        publishedAtRef.current = Date.now();
        announce(true);
      } catch (err: unknown) {
        if (isCancelled()) return;
        console.error("[PhoneScreenShareSync] Failed to start the screen share:", err);
        const worthReporting = isStartFailureWorthReporting({
          platform: "mobile",
          pickedShareSourceId: useVoiceStore.getState().pickedShareSourceId,
          err,
        });
        if (worthReporting) {
          const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
          reportShareStoppedItself("start_failed", null, detail, "mobile");
        }
        useVoiceStore.getState().setStreaming(false);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [isStreaming, announce]);

  // A reloaded page takes the running call over, and the share the old page started runs on with it.
  // Without this the button would offer to start one while the screen is being sent.
  const callId = useVoiceStore((s) => s.voiceTarget?.kind === "call" ? s.voiceTarget.callId : null);
  useEffect(() => {
    if (!callId) return;
    let stale = false;
    isNativeCallShareActive(callId)
      .then((active) => {
        if (stale || !active || appliedRef.current) return;
        appliedRef.current = true;
        publishedAtRef.current = Date.now();
        useVoiceStore.getState().setStreaming(true);
        announce(true);
      })
      .catch((err: unknown) => {
        console.error("[PhoneScreenShareSync] Failed to look for a running share:", err);
      });
    return () => {
      stale = true;
    };
  }, [callId, announce]);

  // Ended outside the app: Control Center on iOS, the system notification on Android, or the server
  // closing the share's room. Stopping it from the app clears isStreaming first, so a share still
  // marked live here ended on its own — reported like the browser's.
  useEffect(() => {
    let removeListener: (() => void) | null = null;
    let unmounted = false;

    void onNativeScreenShareStopped(() => {
      if (useVoiceStore.getState().isStreaming) {
        reportShareStoppedItself("track_ended", publishedAtRef.current, undefined, "mobile");
        publishedAtRef.current = null;
        useVoiceStore.getState().setStreaming(false);
      }
      announce(false);
    }).then((cleanup) => {
      if (unmounted) cleanup();
      else removeListener = cleanup;
    });

    return () => {
      unmounted = true;
      removeListener?.();
    };
  }, [announce]);

  // Started from iOS Control Center: shared like a start from the app while in a call; with no call there
  // is nowhere to share, so the broadcast is ended.
  useEffect(() => {
    let removeListener: (() => void) | null = null;
    let unmounted = false;

    void onNativeScreenShareStartedBySystem(() => {
      const { currentVoiceChannelId, voiceTarget, isStreaming } = useVoiceStore.getState();
      if (!currentVoiceChannelId && voiceTarget?.kind !== "call") {
        stopNativeScreenShare().catch((err: unknown) => {
          console.error("[PhoneScreenShareSync] Failed to end a broadcast outside a call:", err);
        });
        return;
      }
      if (!isStreaming) useVoiceStore.getState().setStreaming(true);
    }).then((cleanup) => {
      if (unmounted) cleanup();
      else removeListener = cleanup;
    });

    return () => {
      unmounted = true;
      removeListener?.();
    };
  }, []);

  return null;
}

export default PhoneScreenShareSync;
