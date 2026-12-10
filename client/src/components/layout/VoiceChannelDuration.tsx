/**
 * VoiceChannelDuration — shows live call duration ("0:14", "1:23:45") next to
 * a voice channel in the sidebar. Self-ticking 1s interval so re-renders are
 * scoped to this leaf and don't repaint the whole channel tree.
 *
 * Elapsed time is computed from Date.now() at render time (not from stored
 * state) so any re-render between ticks always shows the true elapsed —
 * a stale state value can't cause the display to jump or lag.
 */

import { useVoiceStore } from "../../stores/voiceStore";
import { formatCallDuration } from "../../utils/formatCallDuration";
import { useSecondClock } from "../../hooks/useSecondClock";

type Props = { channelId: string; className?: string };

function VoiceChannelDuration({ channelId, className = "ch-tree-voice-duration" }: Props) {
  const startedAt = useVoiceStore((s) => s.channelTimers[channelId]);
  const now = useSecondClock(!!startedAt);

  if (!startedAt) return null;

  return <span className={className}>{formatCallDuration(now - startedAt / 1000)}</span>;
}

export default VoiceChannelDuration;
