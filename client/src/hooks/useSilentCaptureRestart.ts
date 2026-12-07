/**
 * The voice channel's mic, watched for a dead capture (audio/silentCaptureMonitor).
 */
import { useEffect } from "react";
import { ConnectionState, Track } from "livekit-client";
import type { LocalAudioTrack, LocalParticipant, Room } from "livekit-client";
import { watchSilentCapture } from "../audio/silentCaptureMonitor";
import { rawCaptureTrack } from "../audio/rawCapture";

export function useSilentCaptureRestart(room: Room, localParticipant: LocalParticipant): void {
  useEffect(() => {
    const micTrack = () => localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
    return watchSilentCapture({
      isActive: () => room.state === ConnectionState.Connected,
      capture: () => {
        const track = micTrack();
        return track ? rawCaptureTrack(track) : undefined;
      },
      isMuted: () => micTrack()?.isMuted ?? true,
      // Same constraints: the chosen device (exact) and the call's processing.
      reopen: async () => {
        await micTrack()?.restartTrack();
      },
    });
  }, [room, localParticipant]);
}
