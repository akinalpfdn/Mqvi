/**
 * What the server is told about this client's own screen share. Shared by the browser/Electron share
 * (VoiceStateManager) and the phone's native share (PhoneScreenShareSync).
 */
import { useVoiceStore } from "../stores/voiceStore";
import { useServerStore } from "../stores/serverStore";
import * as voiceApi from "../api/voice";

/** Presence: viewers can watch, and the sidebar shows the share, only while this says it is live. */
export function announceShare(isLive: boolean): void {
  if (useVoiceStore.getState().voiceTarget?.kind === "call") return;
  const { _wsSend, screenShareQuality } = useVoiceStore.getState();
  _wsSend?.("voice_state_update_request", {
    is_streaming: isLive,
    // The ceiling the sharer picked, sent only when starting — the server clears it on stop.
    share_quality: isLive ? screenShareQuality : undefined,
  });
}

/** How long a call may take to end after its share did, before the share counts as ended on its own. */
export const CALL_END_GRACE_MS = 3_000;

/**
 * Reports a share started here — the browser's or the phone's — that ended without the stop button.
 * The voice channel's own server, not the one on screen: the user may be browsing another server
 * while in voice. Helper engines report their own — see voiceStore.endNativeCaptureByHelper.
 *
 * A call that ends closes its room, and the share can be gone before the end reaches this app: in a
 * call only a share the call outlives is reported.
 */
export function reportShareStoppedItself(
  reason: voiceApi.ScreenShareStopReason,
  startedAt: number | null,
  detail?: string,
  engine: voiceApi.StopReportEngine = "browser"
): void {
  const { currentVoiceServerId, currentVoiceChannelId, voiceTarget } = useVoiceStore.getState();
  const aliveMs = startedAt === null ? 0 : Date.now() - startedAt;
  if (voiceTarget?.kind === "call") {
    const { callId } = voiceTarget;
    setTimeout(() => {
      const now = useVoiceStore.getState().voiceTarget;
      if (now?.kind !== "call" || now.callId !== callId) return;
      void voiceApi.reportCallScreenShareStop(callId, engine, reason, aliveMs, detail);
    }, CALL_END_GRACE_MS);
    return;
  }
  const serverId = currentVoiceServerId ?? useServerStore.getState().activeServerId;
  if (!serverId || !currentVoiceChannelId) return;
  void voiceApi.reportScreenShareStop(serverId, currentVoiceChannelId, engine, reason, aliveMs, detail);
}
