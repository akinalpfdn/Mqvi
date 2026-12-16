/**
 * VoiceParticipant — a participant of the JS LiveKit room (web, Electron).
 * LOCAL speaking is analyzed via a local AnalyserNode (instant); REMOTE comes from SFU speaker info.
 */

import { useContext } from "react";
import { DirectCallContext } from "./directCall";
import { Track } from "livekit-client";
import { useIsSpeaking, useParticipantTracks, VideoTrack, type TrackReference } from "@livekit/components-react";
import type { Participant } from "livekit-client";
import VoiceParticipantTile from "./VoiceParticipantTile";

type VoiceParticipantProps = {
  participant: Participant;
  camera?: TrackReference;
  /** Compact mode for screen share strip */
  compact?: boolean;
};

function VoiceParticipant({ participant, compact = false, camera }: VoiceParticipantProps) {
  const rawSpeaking = useIsSpeaking(participant);
  const call = useContext(DirectCallContext);
  const tile = {
    userId: participant.identity,
    rawSpeaking,
    fallbackName: participant.name,
    compact,
    camera: camera && (
      <VideoTrack trackRef={camera} manageSubscription muted
        className={participant.isLocal ? "call-camera local" : "call-camera"}
        onDoubleClick={(event) => void event.currentTarget.requestFullscreen?.().catch(() => {})} />
    ),
  };
  return call ? <CallParticipant {...tile} /> : <VoiceParticipantTile {...tile} />;
}

/** DM rooms have no channel presence. A screen is advertised before anyone watches it. */
function CallParticipant(props: React.ComponentProps<typeof VoiceParticipantTile>) {
  const tracks = useParticipantTracks([Track.Source.Microphone, Track.Source.ScreenShare], props.userId);
  const mic = tracks.find((ref) => ref.source === Track.Source.Microphone);
  return (
    <VoiceParticipantTile
      {...props}
      callMedia={{
        muted: !mic || mic.publication.isMuted,
        streaming: tracks.some((ref) => ref.source === Track.Source.ScreenShare),
      }}
    />
  );
}

export default VoiceParticipant;
