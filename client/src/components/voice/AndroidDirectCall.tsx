import { useEffect, useRef } from "react";
import { findAdoptableNativeCall } from "../../native/nativeP2PCall";
import { useAuthStore } from "../../stores/authStore";
import { keepAliveMsOf, useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { SERVER_URL } from "../../utils/constants";
import { INSTANCE_ID } from "../../utils/deviceId";
import { ensureMicPermission } from "../../utils/devicePermissions";
import { NativeVoice, nativeVoiceReleased, startVoiceCallService } from "../../utils/nativePlugins";

/** A ringing notification can answer while the app is asleep or before the first page loads. */
export default function AndroidDirectCall({ connected, dropped }: { connected: () => void; dropped: () => void }) {
  const target = useVoiceStore((s) => s.voiceTarget);
  const token = useVoiceStore((s) => s.livekitToken);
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
    const listener = NativeVoice.addListener("nativeDirectCall", ({ kind, callId }) => {
      if (disposed) return;
      const store = useP2PCallStore.getState();
      if (kind === "adopt") void adopt();
      if (kind === "ended" && store._adoptCandidate?.callId === callId) void store.abandonAdoption();
      if (store.activeCall?.id !== callId) return;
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
      await NativeVoice.connect({
        url: livekitUrl, token, isMuted: isMuted || isDeafened, isDeafened,
        callId: call.id, instanceId: INSTANCE_ID, serverUrl: SERVER_URL,
        isCaller: call.caller_id === useAuthStore.getState().user?.id,
        endKey: call.end_key, keepAliveMs: keepAliveMsOf(call.keep_alive_ms), adoptFrom,
      });
      if (!current()) return;
      if (adoptFrom) useP2PCallStore.setState({ _adopted: null });
      connected();
    };
    void join().catch(() => {
      if (current()) useP2PCallStore.getState().endCall("failed");
    });
    return () => { disposed = true; };
  }, [target, token, connected]);

  return null;
}
