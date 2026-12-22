/**
 * VoiceParticipant — a participant of the JS LiveKit room (web, Electron).
 * LOCAL speaking is analyzed via a local AnalyserNode (instant); REMOTE comes from SFU speaker info.
 */

import { useContext } from "react";
import { DirectCallContext } from "./directCall";
import { Track } from "livekit-client";
import { useIsSpeaking, useParticipantTracks, type TrackReference } from "@livekit/components-react";
import type { Participant } from "livekit-client";
import CameraVideo from "./CameraVideo";
import VoiceParticipantTile from "./VoiceParticipantTile";

type VoiceParticipantProps = {
  participant: Participant;
  camera?: TrackReference;
  cameraHidden: boolean;
  focused: boolean;
  onFocusCamera: () => void;
  /** Compact mode for screen share strip */
  compact?: boolean;
};

function VoiceParticipant({ participant, compact = false, camera, cameraHidden, focused, onFocusCamera }: VoiceParticipantProps) {
  const rawSpeaking = useIsSpeaking(participant);
  const call = useContext(DirectCallContext);
  const tile = {
    userId: participant.identity,
    rawSpeaking,
    fallbackName: participant.name,
    compact,
    cameraAvailable: !!camera,
    // Unmounting the managed VideoTrack also releases its remote subscription.
    camera: camera && !cameraHidden && (
      <CameraVideo key={camera.publication.trackSid} camera={camera} local={participant.isLocal} compact={compact}
        focused={focused} onFocusCamera={onFocusCamera} />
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
