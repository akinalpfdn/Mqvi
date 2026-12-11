/**
 * Whether the app shows its own incoming-call screen. An iOS app answered from it while CallKit rang the
 * same call raced CallKit: ending the CallKit entry and activating its own audio session at once, the
 * session could not be activated (measured 2026-12-11). A call CallKit rings on this device is answered
 * through CallKit alone; the app's screen is for the calls it does not ring (do-not-disturb, invisible,
 * no VoIP token), which the server names in `p2p_call_rung`.
 */
export type RingDecision = { callId: string; callKitHere: boolean } | null;

/** How long an iOS app waits for the server's word or CallKit before showing its own screen anyway. */
export const OWN_SCREEN_WAIT_MS = 4_000;

export function showsOwnIncomingScreen(args: {
  isIOS: boolean;
  callId: string;
  systemRingingCallId: string | null;
  ringDecision: RingDecision;
  /** OWN_SCREEN_WAIT_MS passed with no word: a server that does not send it, or a lost event. */
  waitedOut: boolean;
}): boolean {
  const { isIOS, callId, systemRingingCallId, ringDecision, waitedOut } = args;
  if (!isIOS) return true;
  if (systemRingingCallId === callId) return false;
  if (ringDecision?.callId === callId) return !ringDecision.callKitHere;
  return waitedOut;
}
