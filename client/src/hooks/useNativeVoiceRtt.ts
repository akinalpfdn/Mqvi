/**
 * The user bar's ping in native voice: the page has no LiveKit room there, so it asks the native one
 * every few seconds, as VoiceStateManager asks the page's room. Stops for good where the native
 * plugin has no such method (the iOS app, for now) instead of failing every few seconds.
 */
import { useEffect } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { nativeVoiceRtt } from "../utils/nativePlugins";

export const NATIVE_RTT_POLL_MS = 3_000;

export function useNativeVoiceRtt(): void {
  useEffect(() => {
    let stopped = false;
    const poll = () => {
      nativeVoiceRtt()
        .then((rtt) => {
          if (!stopped && rtt !== null) useVoiceStore.getState().setRtt(rtt);
        })
        .catch(() => {
          stopped = true;
          clearInterval(timer);
        });
    };
    const timer = setInterval(poll, NATIVE_RTT_POLL_MS);
    poll();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
}
