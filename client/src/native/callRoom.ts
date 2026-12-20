import { INSTANCE_ID } from "../utils/deviceId";
import { NativeVoice } from "../utils/nativePlugins";
import { getCapacitorPlatform, SERVER_URL } from "../utils/constants";

export type AdoptableCall = {
  callId: string;
  groupId?: string;
  /** The page instance that ran it; the server hands the call over only in its name. */
  instanceId?: string;
  isCaller: boolean;
  state: "connected" | "reconnecting";
  micEnabled: boolean;
  videoEnabled: boolean;
  facing: "front" | "back";
  remoteVideo: boolean;
  volume: number;
  /** Deafened when the page died; the volume above is the setting, not the silence. */
  deafened: boolean;
  /** CallKit shows it, so hanging up in the app must take that screen down too. Always false on Android. */
  inCallKit: boolean;
};

/**
 * Whether this app's socket claims native call media (`native_media=1`): its death then says
 * nothing and the server keeps the call for hours. iOS only, where the claim is checked against
 * the device's VoIP token. Android proves its media alive while the page is frozen instead
 * (native keep-alives, POST /api/calls/{id}/alive): no claim, no hours-long hold on a dead app.
 */
export function claimsNativeMediaSocket(): boolean {
  return getCapacitorPlatform() === "ios";
}

/** A call the old page left running whose media is still alive, or null. Mobile apps only. */
export async function findAdoptableNativeCall(): Promise<AdoptableCall | null> {
  if (!["android", "ios"].includes(getCapacitorPlatform())) return null;
  try {
    const call = await NativeVoice.adoptableCall({ server: SERVER_URL, instanceId: INSTANCE_ID });
    return call.callId ? call : null;
  } catch (err) {
    console.error("[p2p] checking for a call to take over failed:", err);
    return null;
  }
}
