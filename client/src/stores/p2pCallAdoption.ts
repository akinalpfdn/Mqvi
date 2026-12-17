/**
 * Taking over a call the previous page ran. iOS can kill the page (WKWebView's process) in the
 * background while the call's native media runs on; the reloaded page is a new app instance that
 * asks the server to hand it the call, instead of hanging up a healthy call.
 */

import { callClock } from "./shared/callClock";
import type { StoreApi } from "zustand";

import { usesCallRoom, getCapacitorPlatform } from "../utils/constants";
import { NativeVoice } from "../utils/nativePlugins";
import { leaveVoiceForCall } from "./shared/voiceControl";
import { useVoiceStore } from "./voiceStore";
import { NativeP2PCall, type AdoptableCall } from "../native/nativeP2PCall";
import { remoteVideo } from "./shared/p2pRemoteVideo";
import type { P2PCallStore } from "./p2pCallStore";

/** How long a reloaded page waits for the server to hand it the call its predecessor ran. */
const ADOPT_WAIT_MS = 30_000;

function nativeRoom() {
  return ["ios", "android"].includes(getCapacitorPlatform()) && usesCallRoom();
}

function discard({ callId, instanceId }: AdoptableCall) {
  return nativeRoom()
    ? NativeVoice.discardOrphanedCall({ callId, instanceId })
    : NativeP2PCall.discardOrphanedCall();
}

type AdoptionSlice = Pick<
  P2PCallStore,
  "_adoptCandidate" | "_adoptTimer" | "_adopted" | "holdAdoptableCall" | "handleCallAdopted" | "abandonAdoption"
>;

export function createAdoptionSlice(
  set: StoreApi<P2PCallStore>["setState"],
  get: StoreApi<P2PCallStore>["getState"],
): AdoptionSlice {
  let abandoning = false;
  let release: Promise<boolean> | null = null;
  return {
    _adoptCandidate: null,
    _adoptTimer: null,
    _adopted: null,

    holdAdoptableCall: (call) => {
      if (get()._adoptCandidate || get().activeCall?.status === "active") return;
      const room = nativeRoom();
      abandoning = false;
      // Without the old page's instance the server cannot hand the call over; and once this page
      // has connected without claiming it, the server has already released it.
      if (!call.instanceId || (!room && get()._sessionId)) {
        void discard(call).catch(() => {});
        get().endOrphanedCall(call.callId, call.instanceId);
        return;
      }
      // Counted from now, not from the connection: with no connection at all the call would run on
      // with no screen to end it from.
      set({ _adoptCandidate: call, _adoptTimer: setTimeout(() => get().abandonAdoption(), ADOPT_WAIT_MS) });
      if (room && get()._sessionId) get().resumeCallAfterReconnect();
    },

    handleCallAdopted: (data) => {
      const { _adoptCandidate: candidate, _adoptTimer } = get();
      if (abandoning || !candidate || candidate.callId !== data.id) return;
      if (_adoptTimer) clearTimeout(_adoptTimer);
      const room = nativeRoom();
      const acceptedAt = data.accepted_at ? Date.parse(data.accepted_at) : NaN;
      set({
        _adoptCandidate: null,
        _adoptTimer: null,
        _adopted: { callId: data.id, inCallKit: candidate.inCallKit, ...(room ? { instanceId: candidate.instanceId } : {}) },
        activeCall: { ...data, status: "active" },
        incomingCall: null,
        isMuted: !candidate.micEnabled,
        isDeafened: candidate.deafened,
        isVideoOn: candidate.videoEnabled,
        cameraFacing: candidate.facing,
        remoteVolume: candidate.volume,
        ...callClock(set, data.id, acceptedAt),
      });
      if (room) {
        if (useVoiceStore.getState().currentVoiceChannelId) leaveVoiceForCall();
        // The native room already owns the microphone. A normal join tears it down.
        useVoiceStore.setState((voice) => ({
          voiceTarget: { kind: "call", callId: data.id },
          _joinGeneration: voice._joinGeneration + 1,
          isMuted: !candidate.micEnabled, isDeafened: candidate.deafened,
          livekitToken: null, livekitUrl: null,
        }));
        set({ mediaStatus: "connecting" });
        void get().refreshRoom();
        return;
      }
      set(remoteVideo(get(), { remoteTrackVideo: candidate.remoteVideo }));

      const engine = get()._ensureEngine();
      void engine?.takeOver(candidate).then((running) => {
        if (running) engine.resync();
        else if (get().activeCall?.id === data.id) get().endCall("failed");
      });
      // What the peer's camera is doing was lost with the old page; ask, and say ours again.
      get()._sendWS?.("p2p_signal", { call_id: data.id, type: "video-query" });
      set({ _videoAnnounced: null });
    },

    abandonAdoption: () => {
      if (release) return release;
      const { _adoptCandidate: candidate, _adoptTimer } = get();
      if (_adoptTimer) clearTimeout(_adoptTimer);
      set({ _adoptTimer: null });
      if (!candidate) return Promise.resolve(true);
      // Keep the candidate as an audio owner until native confirms release. Ignore late
      // adoption replies immediately; a failed bridge call must block channel voice and be retryable.
      abandoning = true;
      get().endOrphanedCall(candidate.callId, candidate.instanceId);
      release = discard(candidate)
        .then(() => {
          if (get()._adoptCandidate === candidate) set({ _adoptCandidate: null });
          return true;
        })
        .catch((err: unknown) => {
          console.error("[p2p] abandoning native adoption failed:", err);
          return false;
        })
        .finally(() => { release = null; });
      return release;
    },
  };
}
