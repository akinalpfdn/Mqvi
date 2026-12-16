/** DM signalling and lifetime. Only iOS still uses the legacy engine. */
import { usesCallRoom } from "../utils/constants";
import { claimCallRoom, refreshCallRoom, releaseCallRoom } from "./shared/callRoom";
import { callClock } from "./shared/callClock";
import { create } from "zustand";
import i18n from "../i18n";
import type { CallEngineEvents, CallMediaEngine, CameraFacing } from "../call/CallMediaEngine";
import { NativeCallEngine } from "../call/NativeCallEngine";
import { WebCallEngine } from "../call/WebCallEngine";
import { dismissIncomingCallUI } from "../native/p2pCall";
import { usesNativeCallMedia, type AdoptableCall } from "../native/nativeP2PCall";
import { INSTANCE_ID, getDeviceId } from "../utils/deviceId";
import { NativeVoice, startVoiceCallService, stopVoiceCallService } from "../utils/nativePlugins";
import type { P2PCall, P2PCallType, P2PSignalPayload } from "../types";
import { useAuthStore } from "./authStore";
import { useToastStore } from "./toastStore";
import { useVoiceStore } from "./voiceStore";
import { registerP2PCallControl, trackCallEnd, confirmCallEnd } from "./shared/p2pCallControl";
import { leaveVoiceForCall } from "./shared/voiceControl";
import { remoteVideo } from "./shared/p2pRemoteVideo";
import { createAdoptionSlice } from "./p2pCallAdoption";
import { watchSilentCapture } from "../audio/silentCaptureMonitor";

// ─── Types ───

export type LocalEnd = { callId: string; how: "hungUp" | "declined" | "failed" };

type EndedHere = { op: "p2p_call_decline" | "p2p_call_end"; until: number };

type OrphanedEnd = { call_id: string; instance_id?: string };

/** Past the ring timeout the server no longer re-sends the call. */
const ENDED_HERE_TTL = 60_000;

/** Server refusal reasons (ws.P2PCallRefused*). Any other reason is shown as a failure. */
const CALL_REFUSAL_KEYS = new Map<string, string>([
  ["not_friends", "common:callNotFriends"],
  ["unavailable", "common:callUnavailable"],
  ["already_in_call", "common:callAlreadyInCall"],
]);

export type P2PCallStore = {
  /** Active call (ringing or active) — null means not in a call */
  activeCall: P2PCall | null;
  mediaStatus: "connecting" | "connected" | "reconnecting" | null;

  /** Incoming call notification — used by IncomingCallOverlay */
  incomingCall: P2PCall | null;
  /** iOS: the call CallKit is ringing right now. The in-app ring stays quiet for it. */
  systemRingingCallId: string | null;
  /** The server's word on a ring (`p2p_call_rung`): whether CallKit rings this device for the call. */
  ringDecision: { callId: string; callKitHere: boolean } | null;

  /** Local media stream (mic + optional camera) */
  localStream: MediaStream | null;

  /** Remote media stream (received via WebRTC ontrack) */
  remoteStream: MediaStream | null;

  /** Media engine for the current call — owns the connection, the mic and the camera. */
  engine: CallMediaEngine | null;
  /** The engine draws the video outside the page (iOS); the call screen leaves it a hole. */
  isNativeVideo: boolean;
  /** A picture from the peer to show; a remote track's `enabled` cannot say. Derived from below. */
  hasRemoteVideo: boolean;
  /** The engine sees a live, flowing remote video track. */
  remoteTrackVideo: boolean;
  /** The peer said it stopped putting a picture on that track. Stays false for a peer that
   * never says — an older client — so its track alone decides, as before. */
  peerVideoOff: boolean;
  /** Creates and wires the engine for this call if there is none yet. */
  _ensureEngine: () => CallMediaEngine | null;

  isMuted: boolean;
  /** Deafened for the call: the peer silenced and the microphone off, as channel voice deafens. */
  isDeafened: boolean;
  isVideoOn: boolean;
  /** Which camera is publishing. Drives the mirror on your own preview. */
  cameraFacing: CameraFacing;
  /** A camera or screen change is in flight. One at a time: two in parallel raced each other. */
  _mediaChanging: boolean;
  /** What we last told the peer about our picture; null means tell it again. */
  _videoAnnounced: boolean | null;
  /** The call this device sent an accept for; only it may answer the caller's offer. */
  _acceptSentFor: string | null;
  /** How this device itself last ended a call; read by useCallKit once the call is gone. */
  _localEnd: LocalEnd | null;
  isScreenSharing: boolean;

  /** Remote audio output volume, 0–200 (100 = normal). Above 100 amplifies via Web Audio. */
  remoteVolume: number;
  setRemoteVolume: (volume: number) => void;

  /** Active call duration in seconds — incremented by timer */
  callDuration: number;
  _durationInterval: ReturnType<typeof setInterval> | null;

  /** This connection's id; the server names the winning session when two devices accept. */
  _sessionId: string | null;
  setSessionId: (id: string | null) => void;
  /** Calls ended here before the server heard; its re-delivery on connect must not ring again. */
  _endedHere: Record<string, EndedHere>;
  /** Ends for a call a previous page left running, waiting for a socket sender. */
  _orphanedEnds: OrphanedEnd[];
  /**
   * A call the previous page left running natively. This page cannot resume it; it hangs up in
   * the name of the page that ran it, the only app the server lets end an answered call.
   */
  endOrphanedCall: (callId: string, instanceId?: string) => void;
  /** A call the previous page left running with live media; this page asks to take it over. */
  _adoptCandidate: AdoptableCall | null;
  _adoptTimer: ReturnType<typeof setTimeout> | null;
  /** The adopted call, for useCallKit: it cannot know the call was on the system screen. */
  _adopted: { callId: string; inCallKit: boolean; instanceId?: string } | null;
  /**
   * Settles once boot has asked the native side about a call the previous page left running. The
   * socket waits for it: connecting first would let the server release a call this page takes over.
   */
  _previousPageCallChecked: Promise<void>;
  holdAdoptableCall: (call: AdoptableCall) => void;
  handleCallAdopted: (data: P2PCall) => void;
  /** The take-over failed or the call is gone: stop the native media and hang up. */
  abandonAdoption: () => Promise<boolean>;
  /** The peer said goodbye over the call's own channel. */
  handlePeerHungUp: (callId: string) => void;

  // ─── WS Send ───

  /** Injected WS send callback (DI pattern from useWebSocket) */
  _sendWS: ((op: string, data?: unknown) => boolean | void) | null;
  registerSendWS: (fn: ((op: string, data?: unknown) => boolean | void) | null) => void;

  // ─── Actions ───

  initiateCall: (receiverId: string, callType: P2PCallType) => boolean;
  /** Reclaim a live call after the socket carrying it was replaced. */
  resumeCallAfterReconnect: () => void;
  acceptCall: (callId: string) => void;
  declineCall: (callId: string) => void;
  /** Declined on the system call screen before the call reached the app. */
  declineUnseenCall: (callId: string) => void;
  /** `how` is what the phone's call history records for this device's own end. */
  endCall: (how?: LocalEnd["how"]) => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
  toggleVideo: () => void;
  switchCamera: () => void;
  toggleScreenShare: () => void;
  refreshRoom: () => Promise<void>;
  startWebRTC: (isCaller: boolean) => Promise<void>;
  cleanup: () => void;

  // ─── WS Event Handlers ───

  handleCallInitiate: (data: P2PCall) => void;
  /** Which of the receiver's devices CallKit rings for a call (`p2p_call_rung`). */
  handleCallRung: (data: { call_id: string; callkit_device_ids: string[] | null }) => void;
  handleCallAccept: (data: {
    call_id: string;
    accepted_by?: string;
    accepted_by_instance?: string;
    end_key?: string;
    keep_alive_ms?: string;
  }) => void;
  handleCallDecline: (data: { call_id: string; reason?: string; declined_by?: string }) => void;
  handleCallEnd: (data: { call_id: string; reason?: string; ended_by?: string }) => void;
  handleCallBusy: (data: { receiver_id: string }) => void;
  /** This connection's call was refused. Nothing was set up for it, so there is nothing to undo. */
  handleCallError: (data: { receiver_id: string; reason: string }) => void;
  handleSignal: (data: P2PSignalPayload) => void;
};

/** Legacy Capacitor engines, including the in-page fallback. */
function createEngine(events: CallEngineEvents): CallMediaEngine {
  if (usesNativeCallMedia()) {
    return new NativeCallEngine(events);
  }
  return new WebCallEngine(events, { inputDevice: () => useVoiceStore.getState().inputDevice });
}

// ─── Store ───

function rememberEnded(
  current: Record<string, EndedHere>,
  callId: string,
  op: EndedHere["op"],
): Record<string, EndedHere> {
  const now = Date.now();
  const next: Record<string, EndedHere> = {};
  for (const [id, entry] of Object.entries(current)) {
    if (entry.until > now) next[id] = entry;
  }
  next[callId] = { op, until: now + ENDED_HERE_TTL };
  return next;
}

/** The server's keep-alive interval, a string on the wire; undefined when absent or unusable. */
export function keepAliveMsOf(raw: string | undefined): number | undefined {
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/**
 * Whether a broadcast's "who did this" names another running app. The instance survives a
 * reconnect; the session does not, so this app's own accept from its old socket would otherwise
 * read as a stranger's. The session is the fallback for a server that sends no instance.
 */
function namesAnotherApp(session: string | undefined, instance: string | undefined, mySession: string | null): boolean {
  if (instance) return instance !== INSTANCE_ID;
  return session !== undefined && session !== mySession;
}

/** Media that fails to start ends the call on the server too, or the peer sits in a silent call. */
function endCallThatFailedToStart(callId: string, err: unknown): void {
  console.error("[p2p] WebRTC start error:", err);
  const store = useP2PCallStore.getState();
  if (store.activeCall?.id === callId) store.endCall("failed");
}


export const useP2PCallStore = create<P2PCallStore>((set, get, api) => ({
  activeCall: null,
  incomingCall: null,
  systemRingingCallId: null,
  ringDecision: null,
  localStream: null,
  remoteStream: null,
  engine: null,
  mediaStatus: null,
  isNativeVideo: false,
  hasRemoteVideo: false,
  remoteTrackVideo: false,
  peerVideoOff: false,
  isMuted: false,
  isDeafened: false,
  isVideoOn: false,
  cameraFacing: "front",
  _mediaChanging: false,
  _videoAnnounced: null,
  _acceptSentFor: null,
  _localEnd: null,
  isScreenSharing: false,
  remoteVolume: 100,
  callDuration: 0,
  _durationInterval: null,
  _sessionId: null,
  _endedHere: {},
  _orphanedEnds: [],
  ...createAdoptionSlice(set, get),
  _previousPageCallChecked: Promise.resolve(),
  _sendWS: null,

  setSessionId: (id) => set({ _sessionId: id }),

  registerSendWS: (fn) => {
    const pending = get()._orphanedEnds;
    if (!fn || pending.length === 0) {
      set({ _sendWS: fn });
      return;
    }
    set({ _sendWS: fn, _orphanedEnds: [] });
    for (const end of pending) fn("p2p_call_end", end);
  },

  handlePeerHungUp: (callId) => {
    if (get().activeCall?.id !== callId) return;
    // The server may not know yet (the peer's page can be suspended); ending it here is safe,
    // an end that names the call can only end that call.
    get()._sendWS?.("p2p_call_end", { call_id: callId });
    set({ _endedHere: rememberEnded(get()._endedHere, callId, "p2p_call_end") });
    dismissIncomingCallUI(callId, "remoteEnded");
    get().cleanup();
  },

  endOrphanedCall: (callId, instanceId) => {
    const { _sendWS, _endedHere, _orphanedEnds } = get();
    const end: OrphanedEnd = instanceId ? { call_id: callId, instance_id: instanceId } : { call_id: callId };
    set({ _endedHere: rememberEnded(_endedHere, callId, "p2p_call_end") });
    if (_sendWS) _sendWS("p2p_call_end", end);
    else set({ _orphanedEnds: [..._orphanedEnds, end] });
  },

  setRemoteVolume: (volume) => {
    const remoteVolume = Math.max(0, Math.min(200, volume));
    set({ remoteVolume });
    get().engine?.setRemoteVolume(remoteVolume);
  },

  // ─── Actions ───

  initiateCall: (receiverId, callType) => {
    const { _sendWS } = get();
    if (!_sendWS) return false;

    return _sendWS("p2p_call_initiate", {
      receiver_id: receiverId,
      call_type: callType,
    }) !== false;
  },

  // The socket carrying the call died and this one replaced it. Media is peer-to-peer and never
  // stopped — but the server scheduled a teardown when the old socket closed, and it identifies
  // the call by SESSION, which just changed. Claim it back, or it is hung up under us and the
  // ICE restart that would have recovered the media is rejected as coming from a stranger.
  resumeCallAfterReconnect: () => {
    const { _sendWS, activeCall, incomingCall, _acceptSentFor, _adoptCandidate } = get();
    if (!_sendWS) return;
    if (_adoptCandidate) {
      _sendWS("p2p_call_adopt", { call_id: _adoptCandidate.callId, instance_id: _adoptCandidate.instanceId });
    }
    // Every call on screen is asked about: the server rebinds it to this socket, or repeats the
    // end that went to the dead one (a ringing receiver has no timeout of its own).
    if (incomingCall && incomingCall.id !== activeCall?.id) {
      _sendWS("p2p_call_resume", { call_id: incomingCall.id });
    }
    if (!activeCall) return;
    // Answered, but the confirmation may have died with the old socket. The server takes this as
    // the answer if the call still rings, or hands this connection the call it already accepted.
    if (activeCall.status === "ringing" && _acceptSentFor === activeCall.id) {
      _sendWS("p2p_call_accept", { call_id: activeCall.id });
      return;
    }

    _sendWS("p2p_call_resume", { call_id: activeCall.id });
    if (usesCallRoom()) {
      if (activeCall.status === "active") void get().refreshRoom();
      return;
    }
    if (activeCall.status !== "active") return;

    // Video announcements are not queued while the socket is down: ours may have been dropped on
    // the way out, and the peer's on the way in. Re-send ours and ask for theirs.
    _sendWS("p2p_signal", { call_id: activeCall.id, type: "video-query" });
    set({ _videoAnnounced: null });
    // Signals are not queued either: an offer or answer lost on the way leaves nobody negotiating.
    get().engine?.resync();
  },

  acceptCall: (callId) => {
    const { _sendWS, incomingCall } = get();
    if (!_sendWS || !incomingCall) return;

    set({ _acceptSentFor: callId });
    _sendWS("p2p_call_accept", { call_id: callId });
  },

  declineCall: (callId) => {
    const { _sendWS, _acceptSentFor, activeCall, _endedHere } = get();
    // Already answered: the server may hold the call as active, where a decline is refused and
    // the caller is left in a silent call. An end works on a ringing and an answered call alike.
    const op = _acceptSentFor === callId ? "p2p_call_end" : "p2p_call_decline";
    _sendWS?.(op, { call_id: callId });
    set({ _localEnd: { callId, how: "declined" }, _endedHere: rememberEnded(_endedHere, callId, op) });
    if (op === "p2p_call_decline") {
      set({ incomingCall: null, activeCall: null });
    } else if (activeCall?.id === callId) {
      get().cleanup();
    } else {
      set({ incomingCall: null, _acceptSentFor: null });
    }
  },

  declineUnseenCall: (callId) => {
    get()._sendWS?.("p2p_call_decline", { call_id: callId });
    set({ _endedHere: rememberEnded(get()._endedHere, callId, "p2p_call_decline") });
  },

  endCall: (how = "hungUp") => {
    const { _sendWS, activeCall, _endedHere } = get();
    if (activeCall) {
      set({
        _localEnd: { callId: activeCall.id, how },
        _endedHere: rememberEnded(_endedHere, activeCall.id, "p2p_call_end"),
      });
    }
    // Name the call: a late hang-up would otherwise end whatever call came after it.
    if (activeCall?.status === "active") trackCallEnd(activeCall.id);
    _sendWS?.("p2p_call_end", activeCall ? { call_id: activeCall.id } : undefined);
    // Local teardown even with no socket to tell the server: the microphone stops now.
    get().cleanup();
  },

  toggleMute: () => {
    const { engine, isMuted, isDeafened } = get();
    const next = !isMuted;
    // Unmuting while deafened undeafens too, as channel voice does.
    if (isDeafened) engine?.setDeafened(false);
    engine?.setMicEnabled(!next);
    set({ isMuted: next, isDeafened: false });
  },

  toggleDeafen: () => {
    const { engine, isDeafened } = get();
    const next = !isDeafened;
    // Deafening mutes the microphone and undeafening unmutes it, as channel voice does.
    engine?.setDeafened(next);
    engine?.setMicEnabled(!next);
    set({ isDeafened: next, isMuted: next });
  },

  toggleVideo: () => {
    const { engine, isVideoOn, _mediaChanging } = get();
    if (!engine || _mediaChanging) return;
    set({ _mediaChanging: true });
    // The engine reports the state it reached, so a denied camera cannot leave the button lit.
    void engine
      .setVideoEnabled(!isVideoOn)
      .catch(() => isVideoOn)
      .then((enabled) => {
        // A call that ended meanwhile has been reset; this result is not the next call's.
        if (get().engine !== engine) return;
        set({ _mediaChanging: false, isVideoOn: enabled });
      });
  },

  switchCamera: () => {
    const { engine, isVideoOn, _mediaChanging } = get();
    if (!engine || !isVideoOn || _mediaChanging) return;
    set({ _mediaChanging: true });
    // The engine reports where it landed; a phone with one camera stays where it was.
    void engine.switchCamera().catch(() => null).then((facing) => {
      // A call that ended meanwhile has been reset; nothing of this switch belongs to it.
      if (get().engine !== engine) return;
      set({ _mediaChanging: false, ...(facing ? { cameraFacing: facing } : {}) });
    });
  },

  toggleScreenShare: () => {
    const { engine, isScreenSharing, _mediaChanging } = get();
    if (!engine) return;
    // Stopping is immediate and always safe, so it is never held back.
    if (isScreenSharing) {
      engine.stopScreenShare();
      set({ isScreenSharing: false });
      return;
    }
    if (_mediaChanging) return;
    set({ _mediaChanging: true });
    void engine
      .startScreenShare()
      .catch(() => false)
      .then((started) => {
        if (get().engine !== engine) return;
        set({ _mediaChanging: false, isScreenSharing: started });
      });
  },

  _ensureEngine: () => {
    if (usesCallRoom()) return null;
    const existing = get().engine;
    if (existing) return existing;

    const activeCall = get().activeCall;
    if (!activeCall) return null;
    const callId = activeCall.id;

    // Every callback re-checks the call: a late event from an engine whose call has ended
    // must not signal into, or mutate, the call that replaced it.
    const isCurrentCall = () => get().activeCall?.id === callId;
    const signal = (payload: Record<string, unknown>) => {
      if (!isCurrentCall()) return;
      get()._sendWS?.("p2p_signal", { call_id: callId, ...payload });
    };

    let connectedOnce = false;
    const engine = createEngine({
      onConnectionState: (state) => {
        if (!isCurrentCall()) return;
        if (state === "connected") connectedOnce = true;
        set({ mediaStatus: state === "connected" ? "connected" : connectedOnce ? "reconnecting" : "connecting" });
      },
      onLocalDescription: (desc) => signal({ type: desc.type, sdp: desc.sdp }),
      onIceCandidate: (candidate) => signal({ type: "ice-candidate", candidate }),
      onIceRestartNeeded: () => signal({ type: "ice-restart" }),
      onLocalStream: (stream) => {
        if (!isCurrentCall()) return;
        set({ localStream: stream });
        // Android 14+ refuses a microphone foreground service unless the mic is already in
        // use, so this waits for the stream instead of firing on accept.
        if (stream) startVoiceCallService("p2p");
      },
      // A native engine's microphone is open now; the page never sees its stream.
      onMediaStarted: () => {
        if (isCurrentCall()) startVoiceCallService("p2p");
      },
      onRemoteStream: (stream) => {
        if (isCurrentCall()) set({ remoteStream: stream });
      },
      onRemoteVideo: (available) => {
        if (isCurrentCall()) set(remoteVideo(get(), { remoteTrackVideo: available }));
      },
      onLocalVideo: (available) => {
        if (isCurrentCall()) set({ isVideoOn: available });
      },
      onScreenShareEnded: () => {
        if (isCurrentCall()) set({ isScreenSharing: false });
      },
      onConnectionLost: () => {
        if (isCurrentCall()) get().endCall("failed");
      },
      onPeerHungUp: () => {
        if (isCurrentCall()) get().handlePeerHungUp(callId);
      },
      onMicrophoneLost: () => {
        if (isCurrentCall()) useToastStore.getState().addToast("error", i18n.t("common:callMicrophoneLost"), 8_000);
      },
    });

    set({ engine, mediaStatus: "connecting", isNativeVideo: engine.rendersVideoNatively });

    // The call can be muted before it has an engine — from the CallKit screen, before the
    // accept has come back. That mute lives only in isMuted until now.
    if (get().isMuted) engine.setMicEnabled(false);
    if (get().isDeafened) engine.setDeafened(true);

    // The call's mic follows the one chosen in voice settings, and a mic that stays silent is
    // reopened, then reported — as in a voice channel. Both live as long as this engine.
    const stopMicWatch = engine.watchedMicrophone ? watchSilentCapture(engine.watchedMicrophone()) : () => {};
    const stopFollowingInput = useVoiceStore.subscribe((state, prev) => {
      if (state.inputDevice !== prev.inputDevice) engine.followInputDevice?.();
    });

    // Tell the peer whenever our picture starts or stops, from the state rather than each
    // toggle. Lives as long as this engine; clearing _videoAnnounced makes it say it again.
    const unsubscribe = api.subscribe((state) => {
      if (!isCurrentCall() || state.engine !== engine) {
        unsubscribe();
        stopMicWatch();
        stopFollowingInput();
        return;
      }
      const sending = state.isVideoOn || state.isScreenSharing;
      if (sending === state._videoAnnounced) return;
      set({ _videoAnnounced: sending });
      signal({ type: sending ? "video-on" : "video-off" });
    });

    return engine;
  },

  refreshRoom: async () => {
    const call = get().activeCall;
    if (call?.status !== "active" || !usesCallRoom()) return;
    await refreshCallRoom(call.id, () => {
      if (get().activeCall?.id !== call.id) return;
      useToastStore.getState().addToast("error", i18n.t("voice:livekitConnectionError"));
      get().endCall("failed");
    });
  },

  startWebRTC: async (isCaller) => {
    const { activeCall, _sendWS } = get();
    if (!activeCall || !_sendWS) return;
    const callId = activeCall.id;

    // Channel voice and a call cannot share the audio session, and the native engine waits for
    // voice to let go of it — so the leaving has to start before the engine does.
    if (usesCallRoom()) {
      if (activeCall.status !== "active") return;
      leaveVoiceForCall();
      claimCallRoom(callId);
      set({ mediaStatus: "connecting", isVideoOn: activeCall.call_type === "video" });
      return get().refreshRoom();
    }
    leaveVoiceForCall();

    const engine = get()._ensureEngine();
    if (!engine) return;

    try {
      await engine.start({
        callId,
        callType: activeCall.call_type,
        isCaller,
        endKey: activeCall.end_key,
        keepAliveMs: keepAliveMsOf(activeCall.keep_alive_ms),
      });
    } catch (err) {
      endCallThatFailedToStart(callId, err);
    }
  },

  cleanup: () => {
    const call = get().activeCall;
    const adoption = get()._adopted;
    if (call && adoption?.instanceId && adoption.callId === call.id) {
      // If the page lost admission, retire only the original native owner.
      void NativeVoice.discardOrphanedCall({ callId: call.id, instanceId: adoption.instanceId }).catch(() => {});
    }
    if (call && usesCallRoom()) releaseCallRoom(call.id);
    const { engine, _durationInterval } = get();

    // Release the mic foreground service this call may have started. The "p2p" holder is
    // idempotent, so a ringing/declined call that never started it is a no-op, and an overlapping
    // channel-voice call keeps its own "voice" hold.
    stopVoiceCallService("p2p");

    // The engine owns the connection and every track it opened, including a screen-share
    // track that never belonged to the local stream.
    engine?.close();

    if (_durationInterval) {
      clearInterval(_durationInterval);
    }

    set({
      activeCall: null,
      _adopted: null,
      incomingCall: null,
      localStream: null,
      remoteStream: null,
      engine: null,
      mediaStatus: null,
      isNativeVideo: false,
      hasRemoteVideo: false,
      remoteTrackVideo: false,
      peerVideoOff: false,
      isMuted: false,
      isDeafened: false,
      isVideoOn: false,
      cameraFacing: "front",
      _mediaChanging: false,
      _videoAnnounced: null,
      _acceptSentFor: null,
      isScreenSharing: false,
      remoteVolume: 100,
      callDuration: 0,
      _durationInterval: null,
    });
  },

  // ─── WS Event Handlers ───

  handleCallRung: (data) => {
    set({ ringDecision: { callId: data.call_id, callKitHere: (data.callkit_device_ids ?? []).includes(getDeviceId()) } });
  },

  handleCallInitiate: (data) => {
    const { activeCall, _sessionId, _endedHere } = get();

    // Ended here while the server had not heard yet; its re-delivery must not ring again.
    const ended = _endedHere[data.id];
    if (ended && ended.until > Date.now()) {
      get()._sendWS?.(ended.op, { call_id: data.id });
      return;
    }

    // The caller's OTHER devices see the outgoing call too. It is not theirs: taking it would
    // flip them to active on accept, open a microphone, and send a second SDP offer for the
    // same call. The server names the session that dialled.
    const userId = useAuthStore.getState().user?.id;
    const isCaller = data.caller_id === userId;
    if (isCaller && namesAnotherApp(data.initiated_by, data.initiated_by_instance, _sessionId)) {
      return;
    }

    if (activeCall) {
      // Already in a call — show as incoming call overlay
      set({ incomingCall: data });
    } else {
      // Both caller and receiver get this event.
      // Component layer decides role based on callerId vs current userId.
      set({ activeCall: data, incomingCall: data });
    }
  },

  handleCallAccept: (data) => {
    const { activeCall, _sessionId, _adoptCandidate } = get();
    // The take-over was refused: another app holds the call.
    if (_adoptCandidate?.callId === data.call_id) {
      if (usesCallRoom() && data.accepted_by_instance === _adoptCandidate.instanceId) return;
      get().abandonAdoption();
      return;
    }
    if (!activeCall || activeCall.id !== data.call_id) return;
    // A resumed call can now belong to another app. Retire our room without
    // sending a hangup to its new owner.
    if (usesCallRoom() && activeCall.status === "active" &&
        activeCall.receiver_id === useAuthStore.getState().user?.id &&
        data.accepted_by_instance && data.accepted_by_instance !== INSTANCE_ID) {
      get().cleanup();
      return;
    }
    // A repeated accept started a second duration timer and leaked the first.
    if (activeCall.status === "active") {
      // Only the key can be new: a state reply after a lost confirmation carries it.
      if (data.end_key && !activeCall.end_key) {
        set({ activeCall: { ...activeCall, end_key: data.end_key, keep_alive_ms: data.keep_alive_ms } });
        get().engine?.setEndKey(data.end_key, keepAliveMsOf(data.keep_alive_ms));
      }
      return;
    }

    const userId = useAuthStore.getState().user?.id;
    const isCaller = activeCall.caller_id === userId;

    // The server broadcasts the accept to every one of the receiver's sessions and names
    // the one that took the call. On the others, drop it: falling through would flip them
    // to "active" and start WebRTC, and since signalling is user-wide too they would
    // answer the caller's offer alongside the device that really answered.
    if (!isCaller && namesAnotherApp(data.accepted_by, data.accepted_by_instance, _sessionId)) {
      dismissIncomingCallUI(data.call_id, "answeredElsewhere");
      get().cleanup();
      return;
    }

    set({
      ...callClock(set, activeCall.id),
      activeCall: {
        ...activeCall,
        status: "active",
        end_key: data.end_key ?? activeCall.end_key,
        keep_alive_ms: data.end_key ? data.keep_alive_ms : activeCall.keep_alive_ms,
      },
      incomingCall: null,
    });
    // An offer that beat this accept already started the engine, without the key.
    if (data.end_key) get().engine?.setEndKey(data.end_key, keepAliveMsOf(data.keep_alive_ms));

    // handleCallAccept fires on both sides.
    // Caller starts WebRTC via startWebRTC(true), receiver via startWebRTC(false).
    // Role determination happens at the component level (userId comparison).
  },

  handleCallDecline: (data) => {
    const { activeCall, incomingCall } = get();
    const t = i18n.t.bind(i18n);
    // Declined on another of our own devices — tear down quietly. The "call declined"
    // toast is for the other party, not for ourselves.
    const declinedBySelf = data.declined_by === useAuthStore.getState().user?.id;

    if (activeCall && activeCall.id === data.call_id) {
      if (declinedBySelf) dismissIncomingCallUI(data.call_id, "declinedElsewhere");
      else useToastStore.getState().addToast("info", t("common:callDeclined"));
      get().cleanup();
      return;
    }

    if (incomingCall && incomingCall.id === data.call_id) {
      if (declinedBySelf) dismissIncomingCallUI(data.call_id, "declinedElsewhere");
      set({ incomingCall: null });
    }
  },

  handleCallEnd: (data) => {
    confirmCallEnd(data.call_id);
    const { activeCall, incomingCall, _adoptCandidate } = get();
    if (_adoptCandidate?.callId === data.call_id) {
      get().abandonAdoption();
      return;
    }
    const reason = data.reason === "timeout" ? "unanswered" : data.reason === "disconnect" ? "failed" : "remoteEnded";
    // A delayed end for a call we already left must not tear down the current
    // one. Only clean up when it matches; otherwise at most drop a stale incoming.
    if (activeCall && activeCall.id === data.call_id) {
      dismissIncomingCallUI(data.call_id, reason);
      get().cleanup();
      return;
    }
    if (incomingCall && incomingCall.id === data.call_id) {
      dismissIncomingCallUI(data.call_id, reason);
      set({ incomingCall: null });
    }
  },

  handleCallBusy: (data) => {
    const t = i18n.t.bind(i18n);
    useToastStore.getState().addToast("warning", t("common:userBusy"));
    // Only tear down an outgoing/ringing attempt to THIS receiver — a stale busy
    // for a prior attempt must never close an unrelated active call.
    const { activeCall } = get();
    if (activeCall && activeCall.status !== "active" && activeCall.receiver_id === data.receiver_id) {
      get().cleanup();
    }
  },

  handleCallError: (data) => {
    const key = CALL_REFUSAL_KEYS.get(data.reason);
    useToastStore.getState().addToast(key ? "warning" : "error", i18n.t(key ?? "common:callFailed"));
  },

  handleSignal: async (data) => {
    if (usesCallRoom()) return;
    const { activeCall } = get();

    // Ignore signals that do not belong to the current call — a delayed offer, answer or
    // candidate from a previous call must not drive negotiation for the one in progress.
    if (!activeCall || data.call_id !== activeCall.id) return;
    const callId = activeCall.id;

    // The dispatcher does not await this handler, so a rejection from the engine would be an
    // unhandled rejection — contain it here.
    try {
      switch (data.type) {
        case "offer": {
          if (!data.sdp) break;
          let engine = get().engine;
          if (!engine) {
            // A sibling device that missed the accept is still ringing and must not answer: it
            // would open its microphone for a call another device took.
            if (activeCall.status !== "active" && get()._acceptSentFor !== callId) break;
            // The offer beat the accept handler. Only the receiver can be here; the caller
            // offers from startWebRTC.
            engine = get()._ensureEngine();
            if (!engine) break;
            try {
              await engine.start({ callId, callType: activeCall.call_type, isCaller: false });
            } catch (err) {
              endCallThatFailedToStart(callId, err);
              break;
            }
            if (get().activeCall?.id !== callId) break;
          }
          await engine.acceptRemoteOffer(data.sdp);
          break;
        }

        case "answer": {
          if (!data.sdp) break;
          await get().engine?.acceptRemoteAnswer(data.sdp);
          break;
        }

        case "ice-candidate": {
          if (!data.candidate) break;
          await get().engine?.addIceCandidate(data.candidate);
          break;
        }

        case "ice-restart": {
          // The peer asked for an ICE restart; our bounded recovery handles it on either side.
          get().engine?.restartIce();
          break;
        }

        case "video-on":
        case "video-off": {
          set(remoteVideo(get(), { peerVideoOff: data.type === "video-off" }));
          break;
        }

        case "video-query": {
          set({ _videoAnnounced: null });
          break;
        }
      }
    } catch (err) {
      console.error("[p2p] handleSignal error:", err);
    }
  },
}));

registerP2PCallControl({
  isAccepted: () => useP2PCallStore.getState().activeCall?.status === "active",
  hasLiveMedia: () => {
    const { activeCall, _adoptCandidate } = useP2PCallStore.getState();
    return activeCall !== null || _adoptCandidate !== null;
  },
  ready: () => useP2PCallStore.getState()._previousPageCallChecked,
  hasCall: () => {
    const { activeCall, _adoptCandidate } = useP2PCallStore.getState();
    return activeCall !== null || _adoptCandidate !== null;
  },
  end: () => {
    const store = useP2PCallStore.getState();
    if (store.activeCall) store.endCall();
    if (store._adoptCandidate) return store.abandonAdoption();
  },
  leave: () => {
    const { activeCall, _acceptSentFor, _adoptCandidate, endCall, cleanup, abandonAdoption } = useP2PCallStore.getState();
    // A call still being taken over from the previous page has its media running.
    if (_adoptCandidate) abandonAdoption();
    if (!activeCall) return;
    // Signing out of one device is not declining: the user's other devices keep ringing.
    const unanswered =
      activeCall?.status === "ringing" &&
      activeCall.receiver_id === useAuthStore.getState().user?.id &&
      _acceptSentFor !== activeCall.id;
    if (unanswered) cleanup();
    else endCall();
  },
});
