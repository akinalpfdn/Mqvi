/**
 * In a room opened with E2EE every remote track goes through the decryption transform, the plain mic
 * included. When livekit-client (2.26+) cannot set that up for a track it takes the subscription back
 * (setSubscribed(false)) and emits EncryptionError; 2.17 left the track playing. Nothing else here
 * subscribes again on its own — mics follow deafen/mute changes, shares the watch list — so the person
 * stayed silent, or the share pictureless, until someone left and rejoined.
 *
 * A track our rules still want is subscribed once more per RETRY_WINDOW_MS. Failing again inside the
 * window a mic gets two bounded delayed retries. A share leaves the watch list. A toast names
 * the person. A failure after the window is a new episode and is retried again.
 *
 * This is also the one place EncryptionError reaches the user: an error that acts on no track (a key
 * mismatch, a frame that would not decrypt, a local problem) gets the generic toast, at most once per
 * GENERIC_TOAST_GAP_MS — the SDK repeats frame errors.
 */

import { useEffect } from "react";
import { RoomEvent, Track } from "livekit-client";
import type { Participant, RemoteTrackPublication, Room } from "livekit-client";
import i18n from "../i18n";
import { useVoiceStore } from "../stores/voiceStore";
import { useToastStore } from "../stores/toastStore";
import { shouldReceiveMic } from "../utils/micSubscription";
import { resolveUserId } from "../utils/constants";

export const RETRY_WINDOW_MS = 60_000;
export const GENERIC_TOAST_GAP_MS = 30_000;

/** Whether our rules want this publication received now. */
function isWanted(source: Track.Source, identity: string): boolean {
  const state = useVoiceStore.getState();
  if (source === Track.Source.Microphone) return shouldReceiveMic(state, identity);
  if (source === Track.Source.ScreenShare || source === Track.Source.ScreenShareAudio) {
    return state.watchingScreenShares[resolveUserId(identity)] ?? false;
  }
  return false;
}

const MIC_DELAYS = [5_000, 20_000];
type Episode = { retriedAt: number; givenUp: boolean; retries: number; timer?: ReturnType<typeof setTimeout> };

export function useRecoverUndecryptableTracks(room: Room): void {
  useEffect(() => {
    const episodes = new Map<string, Episode>();
    let genericToastAt = -Infinity;

    function giveUp(pub: RemoteTrackPublication, participant: Participant) {
      if (pub.source === Track.Source.ScreenShare) {
        useVoiceStore.getState().dropWatchScreenShare(resolveUserId(participant.identity));
        return;
      }
      const name = participant.name || participant.identity;
      useToastStore.getState().addToast("error", i18n.t("e2ee:voiceDecryptFailedFor", { name }), 8000);
    }

    function handleEncryptionError(error: Error, participant?: Participant) {
      console.error("[voice] E2EE encryption error:", error);
      const now = Date.now();
      let actedOnTrack = false;

      if (participant && participant.identity !== room.localParticipant.identity) {
        participant.trackPublications.forEach((publication) => {
          // A remote participant's publications are remote ones; the map is typed for any participant.
          const pub = publication as RemoteTrackPublication;
          // Only the failed-setup path takes a subscription back. Frame errors (a missing key) leave it
          // wanted, and so does a track still on its way: those are not failures to act on.
          if (pub.isDesired || !isWanted(pub.source, participant.identity)) return;
          actedOnTrack = true;

          const episode = episodes.get(pub.trackSid);
          if (!episode || now - episode.retriedAt > RETRY_WINDOW_MS) {
            clearTimeout(episode?.timer);
            episodes.set(pub.trackSid, { retriedAt: now, givenUp: false, retries: 0 });
            pub.setSubscribed(true);
            return;
          }
          if (pub.source === Track.Source.Microphone && !episode.timer && episode.retries < MIC_DELAYS.length) {
            const delay = MIC_DELAYS[episode.retries++];
            episode.timer = setTimeout(() => {
              episode.timer = undefined;
              if (room.remoteParticipants.get(participant.identity) !== participant ||
                  participant.trackPublications.get(pub.trackSid) !== pub ||
                  pub.isDesired || !isWanted(pub.source, participant.identity)) return;
              pub.setSubscribed(true);
            }, delay);
          }
          if (episode.givenUp) return;
          episode.givenUp = true;
          giveUp(pub, participant);
        });
      }

      if (actedOnTrack || now - genericToastAt < GENERIC_TOAST_GAP_MS) return;
      genericToastAt = now;
      useToastStore.getState().addToast("error", i18n.t("e2ee:voiceE2eeError"), 8000);
    }

    room.on(RoomEvent.EncryptionError, handleEncryptionError);
    return () => {
      room.off(RoomEvent.EncryptionError, handleEncryptionError);
      for (const episode of episodes.values()) clearTimeout(episode.timer);
    };
  }, [room]);
}
