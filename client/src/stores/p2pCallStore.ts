/** DM call lifecycle. VoiceProvider owns media. */
import { currentCallTarget, claimCallRoom, refreshCallRoom, releaseCallRoom } from "./shared/callRoom";
import { answerGroup, leaveGroupCall, syncGroupCall } from "./groupCalls";
import { callClock } from "./shared/callClock";
import { forgetOwnCall, letGoIfMoved, syncOwnCall } from "./callMove";
import { create } from "zustand";
import i18n from "../i18n";
import { decideAndroidRing, dismissIncomingCallUI } from "../native/callNotifications";
import type { AdoptableCall } from "../native/callRoom";
import { INSTANCE_ID, getDeviceId } from "../utils/deviceId";
import { NativeVoice, stopVoiceCallService } from "../utils/nativePlugins";
import type { P2PCall, P2PCallType } from "../types";
import { useAuthStore } from "./authStore";
import { useToastStore } from "./toastStore";
import { registerP2PCallControl, trackCallEnd, confirmCallEnd } from "./shared/p2pCallControl";
import { leaveVoiceForCall } from "./shared/voiceControl";
import { createAdoptionSlice } from "./p2pCallAdoption";

// ─── Types ───

export type LocalEnd = { callId: string; how: "hungUp" | "declined" | "failed" };

type EndedHere = { op: "p2p_call_decline" | "p2p_call_end"; until: number };

type OrphanedEnd = { call_id: string; instance_id?: string };

/** Past the ring timeout the server no longer re-sends the call. */
const ENDED_HERE_TTL = 60_000;

/** Server refusal reasons (ws.P2PCallRefused*). Any other reason is shown as a failure. */
const CALL_REFUSAL_KEYS = new Map<string, string>([
  ["not_friends", "common:callNotFriends"],
  ["calls_unavailable", "common:callsUnavailable"],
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

  isMuted: boolean;
  /** Telecom can mute the microphone independently of the user's mic setting. */
  systemMuted: boolean;
  /** Deafened for the call: the peer silenced and the microphone off, as channel voice deafens. */
  isDeafened: boolean;
  isVideoOn: boolean;
  /** Retry this accept after a socket reconnect. */
  _acceptSentFor: string | null;
  /** How this device itself last ended a call; read by useCallKit once the call is gone. */
  _localEnd: LocalEnd | null;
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
  refreshRoom: () => Promise<void>;
  /** camera: whether a video call starts with it on. Off for a call brought from another device. */
  joinCallRoom: (camera?: boolean) => Promise<void>;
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
};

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

export const useP2PCallStore = create<P2PCallStore>((set, get) => ({
  activeCall: null,
  incomingCall: null,
  systemRingingCallId: null,
  ringDecision: null,
  mediaStatus: null,
  isMuted: false,
  systemMuted: false,
  isDeafened: false,
  isVideoOn: false,
  _acceptSentFor: null,
  _localEnd: null,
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

  endOrphanedCall: (callId, instanceId) => {
    const { _sendWS, _endedHere, _orphanedEnds } = get();
    const end: OrphanedEnd = instanceId ? { call_id: callId, instance_id: instanceId } : { call_id: callId };
    set({ _endedHere: rememberEnded(_endedHere, callId, "p2p_call_end") });
    if (_sendWS) _sendWS("p2p_call_end", end);
    else set({ _orphanedEnds: [..._orphanedEnds, end] });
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

  // Reclaim call control independently of the LiveKit connection.
  resumeCallAfterReconnect: () => {
    const { _sendWS, activeCall, incomingCall, _acceptSentFor, _adoptCandidate } = get();
    if (!_sendWS) return;
    if (_adoptCandidate?.groupId) return syncGroupCall("");
    if (activeCall?.group) return;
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
    // The socket owns signaling. A live SDK session renews its own grant;
    // a media drop separately clears the token and requests admission.
    if (activeCall.status === "active" && get().mediaStatus !== "connected" && currentCallTarget(activeCall.id)) {
      void get().refreshRoom();
    }
  },

  acceptCall: (callId) => {
    const { _sendWS, incomingCall } = get();
    if (!incomingCall || incomingCall.id !== callId) return;
    if (incomingCall.group) return answerGroup(incomingCall);
    if (!_sendWS) return;

    set({ _acceptSentFor: callId });
    _sendWS("p2p_call_accept", { call_id: callId });
  },

  declineCall: (callId) => {
    const { _sendWS, _acceptSentFor, activeCall, _endedHere } = get();
    if (activeCall?.group && activeCall.id === callId) return get().endCall("declined");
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
    if (activeCall?.group) {
      set({ _localEnd: { callId: activeCall.id, how } });
      leaveGroupCall(activeCall);
      get().cleanup();
      return;
    }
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
    set({ isMuted: !get().isMuted, isDeafened: false });
  },

  toggleDeafen: () => {
    const next = !get().isDeafened;
    set({ isDeafened: next, isMuted: next });
  },

  refreshRoom: async () => {
    const call = get().activeCall;
    if (call?.status !== "active") return;
    await refreshCallRoom(call.id, async (forbidden) => {
      if (get().activeCall?.id !== call.id) return;
      // Pushed out of the room by the user's other device before its notice got here.
      if (forbidden && await letGoIfMoved(call)) return;
      if (get().activeCall?.id !== call.id) return;
      useToastStore.getState().addToast("error", i18n.t("voice:livekitConnectionError"));
      get().endCall("failed");
    });
  },

  joinCallRoom: async (camera = true) => {
    const { activeCall } = get();
    if (activeCall?.status !== "active") return;
    leaveVoiceForCall();
    claimCallRoom(activeCall.id);
    set({ mediaStatus: "connecting", isVideoOn: camera && activeCall.call_type === "video" });
    return get().refreshRoom();
  },

  cleanup: () => {
    const { activeCall: call, _adopted: adoption, _acceptSentFor } = get();
    // Telecom can be waiting for our socket answer before a native room exists.
    if (call && _acceptSentFor === call.id) decideAndroidRing(call.id, false);
    if (call && adoption?.instanceId && adoption.callId === call.id) {
      // If the page lost admission, retire only the original native owner.
      void NativeVoice.discardOrphanedCall({ callId: call.id, instanceId: adoption.instanceId }).catch(() => {});
    }
    if (call) {
      releaseCallRoom(call.id);
      forgetOwnCall(call.id);
    }
    const { _durationInterval } = get();

    // Release the mic foreground service this call may have started. The "p2p" holder is
    // idempotent, so a ringing/declined call that never started it is a no-op, and an overlapping
    // channel-voice call keeps its own "voice" hold.
    stopVoiceCallService("p2p");

    if (_durationInterval) {
      clearInterval(_durationInterval);
    }

    set({
      activeCall: null,
      _adopted: null,
      incomingCall: null,
      mediaStatus: null,
      isMuted: false,
      systemMuted: false,
      isDeafened: false,
      isVideoOn: false,
      _acceptSentFor: null,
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

    // Only the originating device should join the room when the receiver answers.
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
      if (data.accepted_by_instance === _adoptCandidate.instanceId) return;
      get().abandonAdoption();
      return;
    }
    // Answered on another of this user's devices, which this one can take it over from.
    if (activeCall?.id !== data.call_id) syncOwnCall();
    if (!activeCall || activeCall.id !== data.call_id) return;
    // A resumed call can now belong to another app. Retire our room without
    // sending a hangup to its new owner.
    if (activeCall.status === "active" &&
        activeCall.receiver_id === useAuthStore.getState().user?.id &&
        data.accepted_by_instance && data.accepted_by_instance !== INSTANCE_ID) {
      get().cleanup();
      syncOwnCall();
      return;
    }
    // A repeated accept started a second duration timer and leaked the first.
    if (activeCall.status === "active") {
      // Only the key can be new: a state reply after a lost confirmation carries it.
      if (data.end_key && !activeCall.end_key) {
        set({ activeCall: { ...activeCall, end_key: data.end_key, keep_alive_ms: data.keep_alive_ms } });
      }
      return;
    }

    const userId = useAuthStore.getState().user?.id;
    const isCaller = activeCall.caller_id === userId;

    // Only the winning receiver may open its microphone.
    if (!isCaller && namesAnotherApp(data.accepted_by, data.accepted_by_instance, _sessionId)) {
      dismissIncomingCallUI(data.call_id, "answeredElsewhere");
      get().cleanup();
      syncOwnCall();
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
    forgetOwnCall(data.call_id);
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
}));

registerP2PCallControl({
  acceptedId: () => {
    const call = useP2PCallStore.getState().activeCall;
    return call?.status === "active" ? call.id : undefined;
  },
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
