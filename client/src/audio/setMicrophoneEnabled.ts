import { Track } from "livekit-client";
import type { LocalAudioTrack, LocalParticipant, Room } from "livekit-client";

function isExact(constraint: ConstrainDOMString | undefined): boolean {
  return typeof constraint === "object" && constraint !== null && !Array.isArray(constraint) && "exact" in constraint;
}

// Never queue mute behind a pending permission prompt. A later intent
// invalidates both the fallback and any late publication for this participant.
const latest = new WeakMap<LocalParticipant, { enabled: boolean }>();

export function cancelMicrophoneOpen(participant: LocalParticipant) {
  latest.set(participant, { enabled: false });
}

/**
 * LiveKit's setMicrophoneEnabled, with a way out when the chosen mic will not open. The mic is asked
 * for exactly (useSavedAudioDevices), and LiveKit retries an exact request as a preference only when
 * it was given a plain string: a listed mic that fails to open (in use, a driver error) left a muted,
 * push-to-talk or not yet published mic failing on every unmute. It is opened on the default instead.
 */
export async function setMicrophoneEnabled(room: Room, participant: LocalParticipant, enabled: boolean): Promise<void> {
  const intent = { enabled };
  latest.set(participant, intent);
  try {
    await participant.setMicrophoneEnabled(enabled);
  } catch (err) {
    if (latest.get(participant) !== intent) return;
    const cause = err instanceof Error || err instanceof DOMException ? err.name : "";
    if (!["NotReadableError", "OverconstrainedError", "NotFoundError", "AbortError"].includes(cause)) throw err;
    const track = participant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
    const asked = track ? track.constraints.deviceId : room.options.audioCaptureDefaults?.deviceId;
    if (!enabled || !isExact(asked)) throw err;
    console.warn("[setMicrophoneEnabled] The chosen mic did not open, opening the default:", err);
    if (room.options.audioCaptureDefaults) room.options.audioCaptureDefaults.deviceId = "default";
    // Muted, the track only records the device; the unmute below opens it.
    if (track) await track.setDeviceId("default");
    if (latest.get(participant) === intent) await participant.setMicrophoneEnabled(true);
  } finally {
    if (enabled && latest.get(participant)?.enabled === false && participant.isMicrophoneEnabled) {
      await participant.setMicrophoneEnabled(false);
    }
  }
}
