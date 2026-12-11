/**
 * In a room opened with E2EE every remote track goes through the decryption transform, the plain mic
 * included. When livekit-client (2.26+) cannot set that up for a track it takes the subscription back
 * (setSubscribed(false)) and emits EncryptionError; 2.17 left the track playing. Nothing else here
 * subscribes again on its own — mics follow deafen/mute changes, shares the watch list — so the person
 * stayed silent, or the share pictureless, until someone left and rejoined.
 *
 * A track our rules still want is subscribed once more. Failing again it is given up: a share leaves
 * the watch list, a mic or share audio gets a toast that names the person. One retry per publication,
 * so a track that keeps failing cannot loop.
 */

import { useEffect } from "react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, RemoteTrackPublication, Room } from "livekit-client";
import i18n from "../i18n";
import { useVoiceStore } from "../stores/voiceStore";
import { useToastStore } from "../stores/toastStore";
import { shouldReceiveMic } from "../utils/micSubscription";
import { resolveUserId } from "../utils/constants";

/** Whether our rules want this publication received now. */
function isWanted(source: Track.Source, identity: string): boolean {
  const state = useVoiceStore.getState();
  if (source === Track.Source.Microphone) return shouldReceiveMic(state, identity);
  if (source === Track.Source.ScreenShare || source === Track.Source.ScreenShareAudio) {
    return state.watchingScreenShares[resolveUserId(identity)] ?? false;
  }
  return false;
}

export function useRecoverUndecryptableTracks(room: Room): void {
  useEffect(() => {
    const retried = new Set<string>();

    function handleEncryptionError(_error: Error, participant?: Participant) {
      if (!participant || participant.identity === room.localParticipant.identity) return;
      participant.trackPublications.forEach((publication) => {
        // A remote participant's publications are remote ones; the map is typed for any participant.
        const pub = publication as RemoteTrackPublication;
        // Only the failed-setup path takes a subscription back. Frame errors (a missing key) leave it
        // wanted, and so does a track still on its way: those are not failures to act on.
        if (pub.isDesired || !isWanted(pub.source, participant.identity)) return;

        if (!retried.has(pub.trackSid)) {
          retried.add(pub.trackSid);
          pub.setSubscribed(true);
          return;
        }

        if (pub.source === Track.Source.ScreenShare) {
          useVoiceStore.getState().dropWatchScreenShare(resolveUserId(participant.identity));
        } else {
          const name = participant.name || participant.identity;
          useToastStore.getState().addToast("error", i18n.t("e2ee:voiceDecryptFailedFor", { name }), 8000);
        }
      });
    }

    room.on(RoomEvent.EncryptionError, handleEncryptionError);
    return () => {
      room.off(RoomEvent.EncryptionError, handleEncryptionError);
    };
  }, [room]);
}
