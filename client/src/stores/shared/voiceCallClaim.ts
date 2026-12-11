import { useVoiceStore } from "../voiceStore";

/**
 * Claims the call for a switch or a move that runs over awaits. stillOurs turns false once a join, a
 * leave or another move claims it, or the call leaves the channel it was in.
 */
export function claimVoiceCall(): { generation: number; stillOurs: () => boolean } {
  const before = useVoiceStore.getState();
  const from = before.currentVoiceChannelId;
  const generation = before._joinGeneration + 1;
  useVoiceStore.setState({ _joinGeneration: generation });
  return {
    generation,
    stillOurs: () => {
      const now = useVoiceStore.getState();
      return now._joinGeneration === generation && now.currentVoiceChannelId === from;
    },
  };
}
