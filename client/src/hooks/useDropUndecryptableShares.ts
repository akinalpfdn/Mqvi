/**
 * A watched share whose decryption could not be set up leaves the watch list. livekit-client 2.26.3
 * unsubscribes such a track itself and emits EncryptionError; left as watched, its panel stayed up
 * with no picture. The error toast (VoiceProvider) says why; watching again tries once more —
 * nothing here subscribes on its own, so a share that keeps failing cannot loop.
 */

import { useEffect } from "react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, RemoteTrackPublication, Room } from "livekit-client";
import { useVoiceStore } from "../stores/voiceStore";
import { resolveUserId } from "../utils/constants";

export function useDropUndecryptableShares(room: Room): void {
  useEffect(() => {
    function handleEncryptionError(_error: Error, participant?: Participant) {
      if (!participant || participant.identity === room.localParticipant.identity) return;
      // A remote participant's publications are remote ones; the lookup is typed for any participant.
      const share = participant.getTrackPublication(Track.Source.ScreenShare) as RemoteTrackPublication | undefined;
      // Only the failed-setup path takes the share's subscription back (setSubscribed(false)). Frame
      // errors (a missing key) and a failed share-audio setup leave it wanted, and a share still being
      // subscribed is not subscribed yet either: isSubscribed would drop it in that window.
      if (!share || share.isDesired) return;
      useVoiceStore.getState().dropWatchScreenShare(resolveUserId(participant.identity));
    }

    room.on(RoomEvent.EncryptionError, handleEncryptionError);
    return () => {
      room.off(RoomEvent.EncryptionError, handleEncryptionError);
    };
  }, [room]);
}
