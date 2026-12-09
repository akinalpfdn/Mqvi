/**
 * Who is speaking in a DM call, for the speaking rings: the levels WebRTC reports for what is sent and
 * what is received (WebCallEngine.audioLevels), polled while the call is up. A DM call has no SFU to
 * say who speaks, as a voice channel's does.
 */
import { useEffect, useState } from "react";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useSpeakingHold } from "./useSpeakingHold";

/** The page's own engine; a native one names its own, costlier per poll (audioLevelPollMs). */
const POLL_MS = 100;
/**
 * -40 dB, from the traces of 2026-12-05/06: the mic sent -9 to -45 dB while speaking and fell below
 * -60 dB in pauses (the noise gate closes).
 */
export const SPEAKING_LEVEL = 0.01;

export function useP2PSpeaking(): { isLocalSpeaking: boolean; isRemoteSpeaking: boolean } {
  const engine = useP2PCallStore((s) => s.engine);
  const isActive = useP2PCallStore((s) => s.activeCall?.status === "active");
  const isMuted = useP2PCallStore((s) => s.isMuted);
  const [raw, setRaw] = useState({ local: false, remote: false });

  useEffect(() => {
    const audioLevels = engine?.audioLevels?.bind(engine);
    const pollMs = engine?.audioLevelPollMs ?? POLL_MS;
    if (!isActive || !audioLevels) return;
    let cancelled = false;
    let polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      audioLevels()
        .then((levels) => {
          if (cancelled) return;
          const next = {
            local: (levels.local ?? 0) >= SPEAKING_LEVEL,
            remote: (levels.remote ?? 0) >= SPEAKING_LEVEL,
          };
          setRaw((prev) => (prev.local === next.local && prev.remote === next.remote ? prev : next));
        })
        .catch(() => {})
        .finally(() => {
          polling = false;
        });
    }, pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
      setRaw({ local: false, remote: false });
    };
  }, [engine, isActive]);

  return {
    isLocalSpeaking: useSpeakingHold(raw.local && !isMuted && isActive),
    isRemoteSpeaking: useSpeakingHold(raw.remote && isActive),
  };
}
