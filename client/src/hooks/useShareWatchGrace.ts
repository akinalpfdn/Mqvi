/** The voice channel's share-watch grace (utils/shareWatchGrace), for as long as the caller is mounted. */

import { useEffect, useState } from "react";
import { useVoiceStore } from "../stores/voiceStore";
import { createShareWatchGrace } from "../utils/shareWatchGrace";

export function useShareWatchGrace(): ReturnType<typeof createShareWatchGrace> {
  // A watched share whose streamer is still sharing per presence is being restarted.
  const [grace] = useState(() =>
    createShareWatchGrace({
      isStillSharing: (userId) => {
        const { currentVoiceChannelId, voiceStates, voiceTarget } = useVoiceStore.getState();
        // Calls have no channel presence. Allow a brief republish at a new quality.
        if (voiceTarget?.kind === "call") return true;
        if (!currentVoiceChannelId) return false;
        return (voiceStates[currentVoiceChannelId] ?? []).some((s) => s.user_id === userId && s.is_streaming);
      },
      dropWatch: (userId) => useVoiceStore.getState().dropWatchScreenShare(userId),
    })
  );
  useEffect(() => () => grace.dispose(), [grace]);
  return grace;
}
