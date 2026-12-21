import { mayPublishMic } from "./micPermission";
import { Track } from "livekit-client";
import type { LocalAudioTrack, LocalParticipant, Room } from "livekit-client";

// Publication and restart events also fire for the fallback itself. Both
// capture and device switching must respect the same failure for this room.
const failedInputs = new WeakMap<Room, string>();

export function failedMic(room: Room): string | undefined {
  return failedInputs.get(room);
}

export function setFailedMic(room: Room, deviceId?: string): void {
  if (deviceId) failedInputs.set(room, deviceId);
  else failedInputs.delete(room);
}

function exactInput(constraint: ConstrainDOMString | undefined): string | undefined {
  if (!constraint || typeof constraint !== "object" || Array.isArray(constraint)) return;
  return Array.isArray(constraint.exact) ? constraint.exact[0] : constraint.exact;
}

// One outstanding capture per participant. Closing never waits on a permission
// prompt, but a new open must not race that capture or a pending mute.
type MicOperation = { enabled: boolean; done: Promise<void> };
const latest = new WeakMap<LocalParticipant, MicOperation>();

export function cancelMicrophoneOpen(participant: LocalParticipant) {
  const current = latest.get(participant);
  if (current) current.enabled = false;
}

export function setMicrophoneEnabled(room: Room, participant: LocalParticipant, enabled: boolean): Promise<void> {
  // A page unmute can precede the SFU grant. Keep that refused attempt
  // out of the slot the permission callback will use to restore the mic.
  if (enabled && !mayPublishMic(participant.permissions)) {
    cancelMicrophoneOpen(participant);
    return Promise.resolve();
  }
  const previous = latest.get(participant);
  if (!enabled && !previous && !participant.getTrackPublication(Track.Source.Microphone)) {
    return participant.setMicrophoneEnabled(false).then(() => {});
  }
  if (previous?.enabled && enabled) return previous.done;
  const operation = { enabled, done: Promise.resolve() };
  latest.set(participant, operation);
  const current = () => latest.get(participant) === operation;
  const clear = () => { if (current()) latest.delete(participant); };

  if (!enabled) {
    // With no publication LiveKit would poll a pending capture for ten seconds.
    // The opener itself mutes a late publication before releasing its slot.
    const close = participant.isMicrophoneEnabled || participant.getTrackPublication(Track.Source.Microphone)
      ? participant.setMicrophoneEnabled(false).then(() => {})
      : Promise.resolve();
    operation.done = Promise.allSettled([previous?.done, close]).then(clear);
    return close;
  }

  const wanted = () => current() && operation.enabled && mayPublishMic(participant.permissions);
  const open = async () => {
    if (previous) await Promise.allSettled([previous.done]);
    if (!wanted()) return;
    try {
      await openMicrophone(room, participant, wanted);
      if (wanted() && !participant.isMicrophoneEnabled) throw new Error("Microphone publication unavailable");
    } finally {
      if (!wanted() && participant.isMicrophoneEnabled) await participant.setMicrophoneEnabled(false);
    }
  };
  operation.done = open().finally(clear);
  return operation.done;
}

/**
 * LiveKit's setMicrophoneEnabled, with a way out when the chosen mic will not open. The mic is asked
 * for exactly (useSavedAudioDevices), and LiveKit retries an exact request as a preference only when
 * it was given a plain string: a listed mic that fails to open (in use, a driver error) left a muted,
 * push-to-talk or not yet published mic failing on every unmute. It is opened on the default instead.
 */
async function openMicrophone(room: Room, participant: LocalParticipant, wanted: () => boolean): Promise<void> {
  const existing = participant.getTrackPublication(Track.Source.Microphone)?.track;
  const requested = exactInput(existing ? existing.constraints.deviceId : room.options.audioCaptureDefaults?.deviceId);
  try {
    await participant.setMicrophoneEnabled(true);
  } catch (err) {
    if (!wanted()) return;
    const cause = err instanceof Error || err instanceof DOMException ? err.name : "";
    if (!["NotReadableError", "OverconstrainedError", "NotFoundError", "AbortError"].includes(cause)) throw err;
    const track = participant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
    const asked = track ? track.constraints.deviceId : room.options.audioCaptureDefaults?.deviceId;
    if (!requested || exactInput(asked) !== requested) throw err;
    setFailedMic(room, requested);
    console.warn("[setMicrophoneEnabled] The chosen mic did not open, opening the default:", err);
    if (room.options.audioCaptureDefaults) room.options.audioCaptureDefaults.deviceId = "default";
    // Muted, the track only records the device; the unmute below opens it.
    if (track) await track.setDeviceId("default");
    if (wanted()) await participant.setMicrophoneEnabled(true);
  }
}
