import { getCapacitorPlatform } from "./constants";
import { useVoiceStore } from "../stores/voiceStore";
import { useRoomCameraStore } from "../stores/roomCameraStore";

/** Reassert on the join acknowledgement too, since a change during a socket outage was lost. */
export function announceCamera(serverCameraOn?: boolean) {
  const { voiceTarget, voiceJoinId, voiceJoinAcked, _wsSend } = useVoiceStore.getState();
  if (voiceTarget?.kind !== "channel" || !voiceJoinId || !voiceJoinAcked || getCapacitorPlatform() === "ios") return;
  const publishing = useRoomCameraStore.getState().publishingIn === voiceTarget.channelId;
  if (serverCameraOn === publishing) return;
  _wsSend?.("voice_state_update_request", {
    channel_id: voiceTarget.channelId,
    join_id: voiceJoinId,
    is_camera_on: publishing,
  });
}
