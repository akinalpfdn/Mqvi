/** TrackSource.MICROPHONE in a token's canPublishSources (livekit protocol enum). */
const MICROPHONE_SOURCE = 2;

/** The part of LiveKit's ParticipantPermission that says what may be published. */
export type PublishPermission = { canPublish: boolean; canPublishSources: readonly number[] };

/**
 * Whether the token lets this participant send a mic. A member without Speak gets canPublish=false,
 * and a server mute leaves the mic out of the sources: LiveKit then refuses the publish, which is not
 * a dead mic. Unknown before the room connects, when nothing is judged anyway.
 */
export function mayPublishMic(permissions: PublishPermission | undefined): boolean {
  if (!permissions) return true;
  if (!permissions.canPublish) return false;
  return permissions.canPublishSources.length === 0 || permissions.canPublishSources.includes(MICROPHONE_SOURCE);
}
