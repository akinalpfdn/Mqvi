import { useEffect, useRef } from "react";
import { findAdoptableNativeCall } from "../../native/callRoom";
import { useAuthStore } from "../../stores/authStore";
import { handleMovedNatively } from "../../stores/callMove";
import { useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import { keepAliveMsOf, useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { getCapacitorPlatform, SERVER_URL } from "../../utils/constants";
import { remoteAudioGains } from "../../utils/remoteAudioGain";
import { INSTANCE_ID } from "../../utils/deviceId";
import { ensureMicPermission } from "../../utils/devicePermissions";
import { NativeVoice, nativeVoiceReleased, startVoiceCallService } from "../../utils/nativePlugins";

/** A ringing notification can answer while the app is asleep or before the first page loads. */
export default function NativeDirectCall({ connected, dropped }: { connected: () => void; dropped: () => void }) {
  const target = useVoiceStore((s) => s.voiceTarget);
  const token = useVoiceStore((s) => s.livekitToken);
  // PushKit can answer before the next page mounts, including from a muted channel.
  useEffect(() => {
    if (getCapacitorPlatform() !== "ios") return;
    const sync = ({ isMuted, isDeafened }: ReturnType<typeof useVoiceStore.getState>) => {
      void NativeVoice.setCallPreferences({ muted: isMuted, deafened: isDeafened })
        .catch(() => console.error("[NativeDirectCall] could not sync call preferences"));
    };
    // Store actual volume preferences. Native deafen can change while the page sleeps.
    const volumes = (state: ReturnType<typeof useVoiceStore.getState>) => {
      const gains = remoteAudioGains({ ...state, isDeafened: false, isServerDeafened: false });
      void NativeVoice.setRemoteVolumes(gains)
        .catch(() => console.error("[NativeDirectCall] could not sync playback preferences"));
    };
    sync(useVoiceStore.getState());
    volumes(useVoiceStore.getState());
    return useVoiceStore.subscribe((state, previous) => {
      if (state.isMuted !== previous.isMuted || state.isDeafened !== previous.isDeafened) sync(state);
      if (state.masterVolume !== previous.masterVolume || state.userVolumes !== previous.userVolumes ||
          state.screenShareVolumes !== previous.screenShareVolumes) volumes(state);
    });
  }, []);

  const onDrop = useRef(dropped);
  useEffect(() => { onDrop.current = dropped; }, [dropped]);

  useEffect(() => {
    let disposed = false;
    const adopt = async () => {
      const candidate = await findAdoptableNativeCall();
      if (!disposed && candidate && candidate.instanceId !== INSTANCE_ID) {
        useP2PCallStore.getState().holdAdoptableCall(candidate);
      }
    };
    const listener = NativeVoice.addListener("nativeDirectCall", (event) => {
      if (disposed) return;
      const { kind, callId } = event;
      const store = useP2PCallStore.getState();
      if (kind === "adopt") void adopt();
      if (kind === "moved") return void handleMovedNatively(callId);
      if (kind === "ended" && store._adoptCandidate?.callId === callId) void store.abandonAdoption();
      if (store.activeCall?.id !== callId) return;
      if (event.kind === "audio" && store.activeCall.status === "active") {
        useP2PCallStore.setState({ systemMuted: event.muted });
      }
      if (kind === "ended") store.endCall();
      if (kind === "dropped") onDrop.current();
    });
    void listener.then(() => { if (!disposed) void adopt(); });
    return () => { disposed = true; void listener.then((handle) => handle.remove()); };
  }, []);

  useEffect(() => {
    if (target?.kind !== "call" || !token) return;
    let disposed = false;
    const current = () => !disposed && useVoiceStore.getState().voiceTarget === target &&
      useVoiceStore.getState().livekitToken === token && useP2PCallStore.getState().activeCall?.id === target.callId;
    const join = async () => {
      await nativeVoiceReleased();
      if (!current()) return;
      const adoption = useP2PCallStore.getState()._adopted;
      const adoptFrom = adoption?.callId === target.callId ? adoption?.instanceId : undefined;
      if (!adoptFrom && !await ensureMicPermission()) throw new Error("Microphone unavailable");
      if (!current()) return;
      await startVoiceCallService("p2p");
      if (!current()) return;
      const { livekitUrl, isMuted, isDeafened } = useVoiceStore.getState();
      const call = useP2PCallStore.getState().activeCall;
      if (!livekitUrl || !call || !token) return;
      const accountId = useAuthStore.getState().user?.id;
      const isCaller = call.caller_id === accountId;
      await NativeVoice.connect({
        url: livekitUrl, token, isMuted: isMuted || isDeafened, isDeafened,
        callId: call.id, instanceId: INSTANCE_ID, serverUrl: SERVER_URL,
        isCaller, video: call.call_type === "video",
        ...(accountId && (isCaller || accountId === call.receiver_id) && {
          accountId, peerId: isCaller ? call.receiver_id : call.caller_id,
        }),
        ...(call.group && {
          groupId: call.group.id, rejoinKey: call.group.rejoinKey,
          peerId: `group:${call.group.id}:${call.group.membership_id}`,
        }),
        peerName: isCaller ? call.receiver_display_name || call.receiver_username : call.caller_display_name || call.caller_username,
        ...(!call.group && call.rejoin_key && { rejoinKey: call.rejoin_key }),
        endKey: call.end_key, keepAliveMs: keepAliveMsOf(call.keep_alive_ms), adoptFrom,
      });
      if (!current()) return;
      if (adoptFrom) {
        useP2PCallStore.setState({ _adopted: null });
        void useNativeAudioRouteStore.getState().refresh();
      }
      connected();
    };
    void join().catch(() => {
      if (current()) useP2PCallStore.getState().endCall("failed");
    });
    return () => { disposed = true; };
  }, [target, token, connected]);

  return null;
}
