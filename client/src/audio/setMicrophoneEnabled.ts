import { Track } from "livekit-client";
import type { LocalAudioTrack, LocalParticipant, Room } from "livekit-client";

function isExact(constraint: ConstrainDOMString | undefined): boolean {
  return typeof constraint === "object" && constraint !== null && !Array.isArray(constraint) && "exact" in constraint;
}

/**
 * LiveKit's setMicrophoneEnabled, with a way out when the chosen mic will not open. The mic is asked
 * for exactly (useSavedAudioDevices), and LiveKit retries an exact request as a preference only when
 * it was given a plain string: a listed mic that fails to open (in use, a driver error) left a muted,
 * push-to-talk or not yet published mic failing on every unmute. It is opened on the default instead.
 */
export async function setMicrophoneEnabled(room: Room, participant: LocalParticipant, enabled: boolean): Promise<void> {
  try {
    await participant.setMicrophoneEnabled(enabled);
  } catch (err) {
    const track = participant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
    const asked = track ? track.constraints.deviceId : room.options.audioCaptureDefaults?.deviceId;
    if (!enabled || !isExact(asked)) throw err;
    console.warn("[setMicrophoneEnabled] The chosen mic did not open, opening the default:", err);
    if (room.options.audioCaptureDefaults) room.options.audioCaptureDefaults.deviceId = "default";
    // Muted, the track only records the device; the unmute below opens it.
    if (track) await track.setDeviceId("default");
    await participant.setMicrophoneEnabled(true);
  }
}
