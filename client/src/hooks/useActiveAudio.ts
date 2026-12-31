/**
 * The microphone and the output the user bar, the mute and deafen shortcuts, and /mute and /deafen
 * act on: an answered p2p call's while there is one, channel voice's otherwise. The two are never
 * live together (a call leaves voice as it starts), and a call that only rings has neither yet.
 */

import { useCallback } from "react";

import { useMicAccessStore } from "../stores/micAccessStore";
import { useP2PCallStore, type P2PCallStore } from "../stores/p2pCallStore";
import { useVoiceStore } from "../stores/voiceStore";

function callOwnsAudio(state: Pick<P2PCallStore, "activeCall">): boolean {
  return state.activeCall?.status === "active";
}

/** The user is in a call that cannot hear them: the phone does not let the app have the microphone. */
export function useMicMissing(): boolean {
  const isMissing = useMicAccessStore((s) => s.status === "prompt" || s.status === "denied");
  return useP2PCallStore(callOwnsAudio) && isMissing;
}

/** Whether the microphone the user bar shows is muted. */
export function useActiveMicMuted(): boolean {
  const roomCall = useVoiceStore((s) => s.voiceTarget?.kind === "call");
  const callHasAudio = useP2PCallStore(callOwnsAudio) && !roomCall;
  const callMuted = useP2PCallStore((s) => s.isMuted);
  const voiceMuted = useVoiceStore((s) => s.isMuted);
  const blocked = useP2PCallStore((s) => s.systemMuted && callOwnsAudio(s));
  const missing = useMicMissing();
  return blocked || missing || (callHasAudio ? callMuted : voiceMuted);
}

/** Whether the output the user bar shows is deafened. */
export function useActiveDeafened(): boolean {
  const roomCall = useVoiceStore((s) => s.voiceTarget?.kind === "call");
  const callHasAudio = useP2PCallStore(callOwnsAudio) && !roomCall;
  const callDeafened = useP2PCallStore((s) => s.isDeafened);
  const voiceDeafened = useVoiceStore((s) => s.isDeafened);
  return callHasAudio ? callDeafened : voiceDeafened;
}

/** Channel voice's mute toggle, sent to the call instead while an answered call owns the audio. */
export function useToggleActiveMute(toggleVoiceMute: () => void): () => void {
  return useCallback(() => {
    const call = useP2PCallStore.getState();
    if (callOwnsAudio(call) && call.systemMuted) return;
    const { status, allow } = useMicAccessStore.getState();
    if (callOwnsAudio(call) && (status === "prompt" || status === "denied")) return void allow();
    if (callOwnsAudio(call) && useVoiceStore.getState().voiceTarget?.kind !== "call") call.toggleMute();
    else toggleVoiceMute();
  }, [toggleVoiceMute]);
}

/** Channel voice's deafen toggle, sent to the call instead while an answered call owns the audio. */
export function useToggleActiveDeafen(toggleVoiceDeafen: () => void): () => void {
  return useCallback(() => {
    const call = useP2PCallStore.getState();
    if (callOwnsAudio(call) && useVoiceStore.getState().voiceTarget?.kind !== "call") call.toggleDeafen();
    else toggleVoiceDeafen();
  }, [toggleVoiceDeafen]);
}
