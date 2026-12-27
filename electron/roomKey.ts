/**
 * roomKey.ts — the room key a share is started with, checked before it reaches the helper.
 *
 * A channel's room always has one. A DM or group call's never does, and the page then says null.
 * Anything else is a mistake somewhere, and must fail instead of sending the share unencrypted.
 */
export function isRoomKey(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0);
}
