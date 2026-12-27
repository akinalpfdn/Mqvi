/**
 * What the server is told about this client's own screen share. Shared by the browser/Electron share
 * (VoiceStateManager) and the phone's native share (PhoneScreenShareSync).
 */
import { currentCallId, useVoiceStore } from "../stores/voiceStore";
import { useServerStore } from "../stores/serverStore";
import * as voiceApi from "../api/voice";
import { ifCallOutlives } from "./callShareEnd";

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

/**
 * Reports a share started here — the browser's or the phone's — that ended without the stop button.
 * The voice channel's own server, not the one on screen: the user may be browsing another server
 * while in voice. Helper engines report their own — see voiceStore.endNativeCaptureByHelper.
 * In a call only a share the call outlives is reported (callShareEnd.ts).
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
    ifCallOutlives(callId, currentCallId, () => {
      void voiceApi.reportCallScreenShareStop(callId, engine, reason, aliveMs, detail);
    });
    return;
  }
  const serverId = currentVoiceServerId ?? useServerStore.getState().activeServerId;
  if (!serverId || !currentVoiceChannelId) return;
  void voiceApi.reportScreenShareStop(serverId, currentVoiceChannelId, engine, reason, aliveMs, detail);
}
