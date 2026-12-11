/**
 * The one way this app sends a voice_join or a channel switch's voice_leave, whatever the socket send
 * at hand: every voice_join carries the call's join id, mute and deafen, and drops a leave still
 * waiting (it belongs to a call that is over and must not end this one).
 */
import { useVoiceStore } from "../voiceStore";
import { forgetVoiceLeave } from "./voiceLeaveOutbox";
import type { VoiceJoinIntent } from "../../types";

type WsSend = (op: string, data?: unknown) => void;

export function sendVoiceJoin(send: WsSend | null | undefined, channelId: string, intent: VoiceJoinIntent): void {
  forgetVoiceLeave();
  const { isMuted, isDeafened, voiceJoinId } = useVoiceStore.getState();
  send?.("voice_join", {
    channel_id: channelId,
    is_muted: isMuted,
    is_deafened: isDeafened,
    intent,
    ...(voiceJoinId ? { join_id: voiceJoinId } : {}),
  });
}

/**
 * The intent that re-registers this app's call: a re-assert once the server acknowledged its join,
 * the join again before that — a join sent into a dead socket never arrived.
 */
export function reassertIntent(): VoiceJoinIntent {
  return useVoiceStore.getState().voiceJoinAcked ? "reassert" : "join";
}

/**
 * A channel switch's leave of the call in channelId: websocket only, as the join that follows moves the call anyway.
 * joinId names the call left; by default the one in the store, which a switch has already replaced by then.
 */
export function sendVoiceSwitchLeave(
  send: WsSend | null | undefined,
  channelId: string,
  joinId: string | null = useVoiceStore.getState().voiceJoinId,
): void {
  send?.("voice_leave", { channel_id: channelId, ...(joinId ? { join_id: joinId } : {}) });
}
