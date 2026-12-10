/**
 * VoiceChannelDuration — shows live call duration ("0:14", "1:23:45") next to
 * a voice channel in the sidebar. Self-ticking 1s interval so re-renders are
 * scoped to this leaf and don't repaint the whole channel tree.
 *
 * Elapsed time is computed from Date.now() at render time (not from stored
 * state) so any re-render between ticks always shows the true elapsed —
 * a stale state value can't cause the display to jump or lag.
 */

import { useEffect, useState } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { formatCallDuration } from "../../utils/formatCallDuration";

type Props = { channelId: string; className?: string };

function VoiceChannelDuration({ channelId, className = "ch-tree-voice-duration" }: Props) {
  const startedAt = useVoiceStore((s) => s.channelTimers[channelId]);
  // Tick counter — value is unused, it just triggers re-renders every second.
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!startedAt) return;
    // Force an immediate re-render so the first frame after startedAt arrives
    // is computed against current Date.now(), not whatever value happened to
    // be in scope from the previous render.
    setTick((t) => t + 1);
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  if (!startedAt) return null;

  return <span className={className}>{formatCallDuration((Date.now() - startedAt) / 1000)}</span>;
}

export default VoiceChannelDuration;
