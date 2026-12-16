/**
 * VoiceParticipant — a participant of the JS LiveKit room (web, Electron, Android).
 * LOCAL speaking is analyzed via a local AnalyserNode (instant); REMOTE comes from SFU speaker info.
 */

import { useContext } from "react";
import { DirectCallContext } from "./directCall";
import { Track } from "livekit-client";
import { useIsSpeaking, useParticipantTracks, VideoTrack } from "@livekit/components-react";
import type { Participant } from "livekit-client";
import VoiceParticipantTile from "./VoiceParticipantTile";

type VoiceParticipantProps = {
  participant: Participant;
  /** Compact mode for screen share strip */
  compact?: boolean;
};

function VoiceParticipant({ participant, compact = false }: VoiceParticipantProps) {
  const rawSpeaking = useIsSpeaking(participant);
  const call = useContext(DirectCallContext);
  if (call) return <CallParticipant participant={participant} compact={compact} rawSpeaking={rawSpeaking} />;
  return (
    <VoiceParticipantTile
      userId={participant.identity}
      rawSpeaking={rawSpeaking}
      fallbackName={participant.name}
      compact={compact}
    />
  );
}

/** The SFU advertises a screen publication before a viewer subscribes. */
function CallParticipant({ participant, compact, rawSpeaking }: VoiceParticipantProps & { rawSpeaking: boolean }) {
  const tracks = useParticipantTracks(
    [Track.Source.Microphone, Track.Source.Camera, Track.Source.ScreenShare], participant.identity
  );
  const camera = tracks.find((ref) => ref.source === Track.Source.Camera && !ref.publication.isMuted);
  const mic = tracks.find((ref) => ref.source === Track.Source.Microphone);
  return (
    <VoiceParticipantTile
      userId={participant.identity}
      rawSpeaking={rawSpeaking}
      compact={compact}
      callMedia={{
        muted: !mic || mic.publication.isMuted,
        streaming: tracks.some((ref) => ref.source === Track.Source.ScreenShare),
        camera: camera && (
          <VideoTrack trackRef={camera} manageSubscription muted
            className={participant.isLocal ? "call-camera local" : "call-camera"}
            onDoubleClick={(event) => void event.currentTarget.requestFullscreen?.().catch(() => {})} />
        ),
      }}
    />
  );
}

export default VoiceParticipant;
