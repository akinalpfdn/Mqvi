/**
 * Lends the page's LiveKit room to a move (stores/shared/voiceMove.ts): the move disconnects it by our own
 * hand and swaps the token, so the call goes to the target room without passing through a leave.
 */
import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { useVoiceStore } from "../../stores/voiceStore";

function VoiceRoomControlBridge() {
  const room = useRoomContext();

  useEffect(() => {
    useVoiceStore.getState().registerVoiceRoomControl({ disconnectForMove: () => room.disconnect() });
    return () => useVoiceStore.getState().registerVoiceRoomControl(null);
  }, [room]);

  return null;
}

export default VoiceRoomControlBridge;
