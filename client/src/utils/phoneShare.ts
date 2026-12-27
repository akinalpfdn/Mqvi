/**
 * Starts the phone's native screen share where the user is: in a voice channel, or in a DM or group
 * call. The native plugin takes only a room's address and token; which room is decided here.
 */
import * as voiceApi from "../api/voice";
import { useP2PCallStore } from "../stores/p2pCallStore";
import { useServerStore } from "../stores/serverStore";
import { useVoiceStore } from "../stores/voiceStore";
import { INSTANCE_ID } from "./deviceId";
import type { ScreenShareQuality } from "../stores/slices/voiceSettingsSlice";
import { startNativeScreenShare, type NativeShareLimits } from "./nativePlugins";

/** The plugin's code for a call whose own connection is not up. */
const CALL_NOT_READY = "CALL_NOT_READY";
/** The rates LiveKit suggests for a 30 fps screen share at each size. */
const LIMITS: Record<ScreenShareQuality, NativeShareLimits> = {
  "720p": { shortSide: 720, maxBitrate: 2_000_000 },
  "1080p": { shortSide: 1080, maxBitrate: 5_000_000 },
};
const CALL_RETRY_DELAYS_MS = [500, 1_000, 2_000, 3_000];

/** True once the share is on the wire, false when cancelled before it got there. Throws when it cannot start. */
export async function startPhoneShare(isCancelled: () => boolean): Promise<boolean> {
  const { voiceTarget } = useVoiceStore.getState();
  if (voiceTarget?.kind === "call") return startCallShare(voiceTarget.callId, isCancelled);

  // The voice channel's server, not the one on screen — a token asked of the server being
  // browsed is refused.
  const { currentVoiceServerId, currentVoiceChannelId } = useVoiceStore.getState();
  const serverId = currentVoiceServerId ?? useServerStore.getState().activeServerId;
  if (!serverId || !currentVoiceChannelId) throw new Error("Not in a voice channel");

  const response = await voiceApi.getScreenShareToken(serverId, currentVoiceChannelId);
  if (isCancelled()) return false;
  if (!response.success || !response.data) throw refused(response.error);
  return started(await startNativeScreenShare(response.data.url, response.data.token, limits()));
}

/**
 * The share needs the call's own connection, which can be coming up or moving to a new room (a group
 * call replaces its room when someone who left may still be in it). That passes within seconds, so it
 * is waited for with a fresh token each time.
 */
async function startCallShare(callId: string, isCancelled: () => boolean): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const result = await tryCallShare(callId, isCancelled);
    if (typeof result === "boolean") return result;
    const delay = CALL_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) throw new Error(`The call is not ready for a share: ${result.waitingFor}`);
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (isCancelled()) return false;
  }
}

async function tryCallShare(callId: string, isCancelled: () => boolean): Promise<boolean | { waitingFor: string }> {
  const { mediaStatus } = useP2PCallStore.getState();
  if (mediaStatus !== "connected") return { waitingFor: `call ${mediaStatus ?? "without media"}` };

  const response = await voiceApi.getCallScreenShareToken(callId, INSTANCE_ID);
  if (isCancelled()) return false;
  if (response.httpStatus === 409) return { waitingFor: "no room granted" };
  if (!response.success || !response.data) throw refused(response.error);
  // The phone's share is sent unencrypted: never into a room that expects a key.
  if (response.data.e2ee_enabled !== false) throw new Error("The call's room is encrypted");
  try {
    return started(await startNativeScreenShare(response.data.url, response.data.token, limits(), callId));
  } catch (err: unknown) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === CALL_NOT_READY) return { waitingFor: "no native room" };
    throw err;
  }
}

function limits(): NativeShareLimits {
  return LIMITS[useVoiceStore.getState().screenShareQuality];
}

function refused(error: string | undefined): Error {
  return new Error(`Screen share token refused: ${error ?? "no data"}`);
}

function started(isStarted: boolean): true {
  if (!isStarted) throw new Error("Native screen share did not start");
  return true;
}
