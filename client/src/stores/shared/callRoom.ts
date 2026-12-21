import { getCallToken } from "../../api/voice";
import { isTransientStatus } from "../../api/client";
import { INSTANCE_ID } from "../../utils/deviceId";
import { useVoiceStore, type VoiceTarget } from "../voiceStore";
import { REJOIN_WINDOW_MS, retryWhileOffline, type TokenOutcome } from "./voiceRejoin";

type CallTarget = Extract<VoiceTarget, { kind: "call" }>;
type Credentials = { url: string; token: string };

let request: AbortController | null = null;

export function currentCallTarget(callId: string): CallTarget | null {
  const target = useVoiceStore.getState().voiceTarget;
  return target?.kind === "call" && target.callId === callId ? target : null;
}

export function claimCallRoom(callId: string): void {
  const voice = useVoiceStore.getState();
  // Supersede any channel join still waiting for permission or a token.
  voice._teardownSession({
    voiceTarget: { kind: "call", callId },
    _joinGeneration: voice._joinGeneration + 1,
    wasReplaced: false,
  });
}

export function releaseCallRoom(callId: string): void {
  if (!currentCallTarget(callId)) return;
  request?.abort();
  request = null;
  useVoiceStore.getState()._teardownSession();
}

async function admission(callId: string, controller: AbortController, signal: AbortSignal): Promise<TokenOutcome<Credentials>> {
  const attempt = new AbortController();
  const cancel = () => attempt.abort();
  signal.addEventListener("abort", cancel, { once: true });
  controller.signal.addEventListener("abort", cancel);
  try {
    const { success, data, httpStatus } = await getCallToken(callId, INSTANCE_ID, attempt.signal);
    if (!success) return { failure: (httpStatus === 409 || isTransientStatus(httpStatus)) ? "transient" : "refused" };
    // Never join an encrypted room without the negotiated DM key.
    if (!data?.token || !data.url || data.e2ee_enabled !== false) return { failure: "refused" };
    return { token: data };
  } catch {
    return { failure: "transient" };
  } finally {
    signal.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", cancel);
  }
}

/** Only the current attempt may attach media or end the call on a refusal. */
export async function refreshCallRoom(callId: string, onFailure: () => void): Promise<void> {
  const target = currentCallTarget(callId);
  if (!target) return;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const stale = () => controller.signal.aborted || currentCallTarget(callId) !== target;
  const credentials = await retryWhileOffline({
    attempt: (signal) => admission(callId, controller, signal),
    shouldStop: stale,
    deadline: Date.now() + REJOIN_WINDOW_MS,
  });
  if (request === controller) request = null;
  if (stale()) return;
  if (!credentials) {
    onFailure();
    return;
  }
  // A websocket replacement does not imply a media disconnect. The SDK
  // renews a live session itself. Changing its connect props would interrupt it.
  if (!useVoiceStore.getState().livekitToken) {
    useVoiceStore.setState({ livekitUrl: credentials.url, livekitToken: credentials.token });
  }
}
