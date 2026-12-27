/**
 * VoiceProvider — Keeps LiveKit connection persistent at AppLayout level.
 *
 * LiveKitRoom lives here so tab switches don't unmount the WebRTC connection.
 * Visual components (VoiceParticipantGrid, ScreenShareView) can mount/unmount
 * freely — the LiveKit context stays alive in the parent.
 *
 * `display:contents` makes the wrapper div invisible to CSS layout.
 * `connect` prop controls connection: false = Room created but not connected.
 *
 * Always-mounted children:
 * - RoomAudioRenderer: keeps remote audio playing across tab switches
 * - VoiceStateManager: syncs store <-> LiveKit state (mute/deafen/PTT/volume)
 * - PhoneScreenShareSync: the phone's native screen share, next to the mobile apps' native voice.
 *   It follows the channel or call, not the token: a call keeps its place through a reconnect
 *
 * E2EE: Server generates a random passphrase per voice room.
 * ExternalE2EEKeyProvider.setKey(passphrase) activates SFrame encryption
 * via LiveKit's built-in e2ee-worker.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LiveKitRoom, RoomAudioRenderer } from "@livekit/components-react";
import { DisconnectReason, ExternalE2EEKeyProvider, LogLevel, setLogLevel } from "livekit-client";
import type { AudioCaptureOptions, RoomOptions } from "livekit-client";
import type { VoiceLeaveReason } from "../../types";

setLogLevel(LogLevel.warn);
// Development only, with MIC_TRACE_FILE (audio/micTrace): after the level above, which it raises.
installMicTrace();
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useAudioDeviceStore } from "../../stores/audioDeviceStore";
import { micDeviceConstraint } from "../../utils/savedAudioDevice";
import { useAuthStore } from "../../stores/authStore";
import { decideAfterVoiceDropOwned, type VoiceDropAction } from "../../stores/shared/voiceDropDecision";
import { adoptNativeVoiceMove, followVoiceMove, nativeVoiceMoveFailed } from "../../stores/shared/voiceMove";
import { installMicTrace } from "../../audio/micTrace";
import { reassertIntent, sendVoiceJoin } from "../../stores/shared/voiceJoin";
import { announceVoiceLeave } from "../../stores/shared/voiceLeaveOutbox";
import { voiceRequest } from "../../api/voiceTimeout";
import { RejoinBudget, REJOIN_WINDOW_MS, retryWhileOffline } from "../../stores/shared/voiceRejoin";
import { useToastStore } from "../../stores/toastStore";
import { useTranslation } from "react-i18next";
import {
  usesNativeVoice,
  nativeVoiceConnect,
  onNativeVoiceActiveSpeakers,
  onNativeVoiceDisconnected,
  onNativeVoiceMoved,
  onNativeVoiceMoveFailed,
  onNativeVoiceEndedBySystem,
  onNativeVoiceMutedBySystem,
  isNativeVoiceReplaced,
} from "../../utils/nativePlugins";
import { VOICE_CONNECT_FAILURE, watchVoiceConnect, type VoiceConnectWatch } from "../../utils/voiceConnectWatch";
import { errorReporting } from "../../errorReporting";
import RoomMedia from "./RoomMedia";
import VoiceStateManager from "./VoiceStateManager";
import NativeVoiceStateSync from "./NativeVoiceStateSync";
import { startNativeAudioRoutes } from "../../stores/nativeAudioRouteStore";
import VoiceRoomControlBridge from "./VoiceRoomControlBridge";
import PhoneScreenShareSync from "./PhoneScreenShareSync";
import NativeDirectCall from "./NativeDirectCall";
import NativeRoomCamera from "./NativeRoomCamera";
import { isCapacitor } from "../../utils/constants";

/** Re-registers this app's call after a drop: never takes a call another app of the user holds. */
function sendReassert(channelId: string) {
  sendVoiceJoin(useVoiceStore.getState()._wsSend, channelId, reassertIntent());
}

/** The system call screen's mute: the app's switch follows it, and the server is told, as a tap on the mic would. */
function followSystemMute(muted: boolean, callId?: string) {
  const store = useVoiceStore.getState();
  if (callId) {
    if (store.voiceTarget?.kind !== "call" || store.voiceTarget.callId !== callId) return;
    // Native media has already applied this change, possibly before the page woke up.
    useVoiceStore.setState(muted ? { isMuted: true } : { isMuted: false, isDeafened: false });
    return;
  }
  if (!store.currentVoiceChannelId) return;
  if (store.isMuted === muted) return;
  store.toggleMute();
  const { isMuted, isDeafened, _wsSend } = useVoiceStore.getState();
  _wsSend?.("voice_state_update_request", { is_muted: isMuted, is_deafened: isDeafened });
}

/** Gives a call up for good after a drop, and tells the server so others stop seeing the user in it. */
function dropCallForGood(channelId: string, leave: () => void, reason: VoiceLeaveReason = "rejoin_failed") {
  announceVoiceLeave(channelId, reason);
  leave();
}

/** A user may have left and rejoined the same channel while the decision was in flight. */
function stillInJoin(channelId: string, joinId: string | null): boolean {
  const current = useVoiceStore.getState();
  return current.currentVoiceChannelId === channelId && current.voiceJoinId === joinId;
}

/**
 * Acts on a drop decision other than a rejoin. Returns true when it was one of those, so the caller
 * goes on to rejoin only when it returns false.
 */
function settleWithoutRejoin(decision: VoiceDropAction, channelId: string): boolean {
  switch (decision.action) {
    case "stay":
      return true;
    case "afk":
      useVoiceStore.getState().handleAFKKick(decision.channelName, decision.serverName);
      return true;
    case "drop":
      useVoiceStore.getState().handleForceDisconnect();
      return true;
    case "replaced":
      useVoiceStore.getState().handleVoiceReplaced(channelId);
      return true;
    case "move":
      followVoiceMove(decision.target, (id) => sendVoiceJoin(useVoiceStore.getState()._wsSend, id, reassertIntent()));
      return true;
    case "rejoin":
      return false;
  }
}

/** Ask for ownership and media in parallel on a normal drop. A long
 * backoff can outlive the answer, so check again before using that token.
 * A wake crossing the deadline gets the same bounded recovery as a late wake. */
async function recoverChannel(channelId: string, stillHere: () => boolean, removedBySFU: boolean) {
  const voice = useVoiceStore.getState();
  const { serverVoiceOwnership: ownership, voiceJoinId: joinId, voiceJoinAcked: joinAcked } = voice;
  const deadline = voice.markVoiceReconnecting() + REJOIN_WINDOW_MS;
  const started = Date.now();
  let refused = false;
  let attempts = 0;
  const attempt = async (signal: AbortSignal) => {
    attempts++;
    const result = await voice.fetchVoiceToken(channelId, undefined, signal);
    if ("failure" in result && result.failure === "refused") refused = true;
    return result;
  };
  const decide = (retry: boolean, retryUntil?: number) => decideAfterVoiceDropOwned({
    retryOwnership: retry ? stillHere : undefined,
    retryUntil,
    ownership, serverId: voice.currentVoiceServerId, userId: useAuthStore.getState().user?.id ?? null,
    channelId, joinId, joinAcked, removedBySFU,
  });
  let settled = false;
  const pending = started < deadline
    ? retryWhileOffline({ attempt, deadline, shouldStop: () => settled || !stillHere() })
    : null;
  let decision = await decide(!pending);
  if (!stillHere() || settleWithoutRejoin(decision, channelId)) {
    settled = true;
    return "settled";
  }
  if (pending) {
    const token = await pending;
    if (!stillHere()) return "settled";
    if (!ownership || !joinAcked || !joinId) return token;
    if (token && Date.now() < deadline && attempts === 1 && Date.now() - started < 2_000) return token;
    decision = await decide(true, token && Date.now() < deadline ? deadline : undefined);
    if (!stillHere() || settleWithoutRejoin(decision, channelId)) return "settled";
    if (refused) return null;
    // A permitted ordinary drop can survive a restart during backoff. Once the
    // window closes, require the same confirmed call and fresh credentials.
    if (Date.now() < deadline) {
      return decision.action === "rejoin" && (decision.confirmed || decision.unaccounted) ? token : null;
    }
  }
  if (decision.action !== "rejoin" || !decision.confirmed || !joinId) return null;
  const result = await voiceRequest(attempt).catch(() => null);
  return result && "token" in result ? result.token : null;
}

type VoiceProviderProps = {
  children: React.ReactNode;
};

function VoiceProvider({ children }: VoiceProviderProps) {
  const { t } = useTranslation("voice");
  const { t: tE2ee } = useTranslation("e2ee");
  const livekitUrl = useVoiceStore((s) => s.livekitUrl);
  const livekitToken = useVoiceStore((s) => s.livekitToken);
  const e2eePassphrase = useVoiceStore((s) => s.e2eePassphrase);
  const leaveVoiceChannel = useVoiceStore((s) => s.leaveVoiceChannel);

  const callTarget = useVoiceStore((s) => s.voiceTarget?.kind === "call" ? s.voiceTarget : null);
  const hasVoiceTarget = useVoiceStore((s) => s.voiceTarget !== null);
  const isInVoice = !!livekitUrl && !!livekitToken;

  // Mobile apps: the native SDK handles the voice connection — don't connect the JS SDK.
  // JS LiveKitRoom stays mounted (for context) but with connect=false.
  const isNativeVoice = usesNativeVoice();
  const isConnected = isInVoice && !isNativeVoice;
  useEffect(startNativeAudioRoutes, []);

  // ─── E2EE Key Provider ───

  // Stable singleton — LiveKit uses PBKDF2 to derive a CryptoKey from passphrase
  const keyProvider = useMemo(() => new ExternalE2EEKeyProvider(), []);

  // SFrame worker runs off main thread. Created/terminated on passphrase toggle.
  // useMemo (not useRef+useEffect) so roomOptions can reference it in the same render pass.
  const encryptionEnabled = !!e2eePassphrase;
  const e2eeWorker = useMemo(() => {
    if (encryptionEnabled) {
      return new Worker(
        new URL("livekit-client/e2ee-worker", import.meta.url)
      );
    }
    return null;
  }, [encryptionEnabled]);

  // Terminate previous worker on passphrase change or unmount
  useEffect(() => {
    return () => {
      e2eeWorker?.terminate();
    };
  }, [e2eeWorker]);

  // Set key when passphrase changes (async PBKDF2 derivation)
  useEffect(() => {
    if (e2eePassphrase) {
      keyProvider.setKey(e2eePassphrase).catch((err: unknown) => {
        console.error("[VoiceProvider] Failed to set E2EE key:", err);
        useToastStore.getState().addToast("error", tE2ee("voiceE2eeError"), 8000);
      });
    }
  }, [e2eePassphrase, keyProvider, tE2ee]);

  // A join that never reaches the voice server is reported (see watchVoiceConnect). One watch per
  // token: a join, or a rejoin's hot-swapped token, is one attempt.
  const roomConnectedRef = useRef(false);
  const connectWatchRef = useRef<VoiceConnectWatch | null>(null);
  // Read at report time: keying the watch on them would restart one that already saw Connected.
  const reportContextRef = useRef({ serverUrl: livekitUrl, e2ee: !!e2eePassphrase });
  reportContextRef.current = { serverUrl: livekitUrl, e2ee: !!e2eePassphrase };
  useEffect(() => {
    if (!isConnected || !livekitToken) {
      roomConnectedRef.current = false;
      return;
    }
    const watch = watchVoiceConnect({
      isRoomConnected: () => roomConnectedRef.current,
      report: (detail) => errorReporting.reportFailure(VOICE_CONNECT_FAILURE, detail),
      context: () => ({ ...reportContextRef.current, online: navigator.onLine }),
    });
    connectWatchRef.current = watch;
    return () => {
      watch.cancel();
      if (connectWatchRef.current === watch) connectWatchRef.current = null;
    };
  }, [isConnected, livekitToken]);

  // Rejoins left in this session; see RejoinBudget for what gives them back.
  const [rejoinBudget] = useState(() => new RejoinBudget());

  const handleConnected = useCallback(() => {
    if (callTarget) {
      const voice = useVoiceStore.getState();
      if (!livekitToken || voice.voiceTarget !== callTarget || voice.livekitToken !== livekitToken) return;
      useP2PCallStore.setState({ mediaStatus: "connected" });
    }
    roomConnectedRef.current = true;
    connectWatchRef.current?.connected();
    rejoinBudget.connected();
    useVoiceStore.getState().clearVoiceReconnecting();
  }, [rejoinBudget, callTarget, livekitToken]);

  // A join or leave the user makes moves the generation; a rejoin's token swap does not.
  const joinGeneration = useVoiceStore((s) => s._joinGeneration);
  useEffect(() => {
    rejoinBudget.joinedByUser();
  }, [rejoinBudget, joinGeneration]);

  /**
   * onDisconnected — handles LiveKit disconnect events.
   *
   * CLIENT_INITIATED fires both on real disconnect AND on connect prop transitions
   * (connect=false -> connect=true). We distinguish them by checking if the store
   * still has an active voice channel — if so, it's a transition disconnect (ignore).
   *
   * For server-initiated disconnects (network blip, token expiry), attempt auto-rejoin
   * with a fresh LiveKit token instead of fully leaving.
   */
  const handleDisconnected = useCallback(
    (reason?: DisconnectReason) => {
      const voice = useVoiceStore.getState();
      if (callTarget || voice.voiceTarget?.kind === "call") {
        if (!callTarget || voice.voiceTarget !== callTarget || !livekitToken ||
            voice.livekitToken !== livekitToken || reason === DisconnectReason.CLIENT_INITIATED) return;
        const call = useP2PCallStore.getState();
        if (call.activeCall?.id !== callTarget.callId) return;
        roomConnectedRef.current = false;
        rejoinBudget.disconnected();
        const rotation = call.activeCall.group && reason === DisconnectReason.ROOM_DELETED;
        if ((!rotation && !rejoinBudget.take()) || (!call.activeCall.group && reason === DisconnectReason.ROOM_DELETED) ||
            reason === DisconnectReason.PARTICIPANT_REMOVED) {
          call.endCall("failed");
          return;
        }
        voice.markVoiceReconnecting();
        useP2PCallStore.setState({ mediaStatus: "reconnecting" });
        // A full SFU disconnect retires the old publications. Never start a
        // new screen capture without another explicit source selection. The desktop helper has a
        // connection of its own, but its sound goes through this one: it ends too.
        voice.stopNativeCapture();
        useVoiceStore.setState({
          voiceTarget: { ...callTarget }, // a new attempt even if the SFU issues an identical grant
          livekitToken: null, livekitUrl: null, isStreaming: false,
          pickedShareSourceId: null, watchingScreenShares: {},
        });
        void call.refreshRoom();
        return;
      }
      roomConnectedRef.current = false;
      rejoinBudget.disconnected();
      // Native voice (mobile): the JS SDK isn't used — ignore all JS disconnect events
      if (isNativeVoice) return;

      const { currentVoiceChannelId, _wsSend, wasReplaced } =
        useVoiceStore.getState();

      // Another app of the user took the call over — don't auto-rejoin (prevents ping-pong loop)
      if (wasReplaced) {
        useVoiceStore.setState({ wasReplaced: false });
        return;
      }

      if (reason === DisconnectReason.CLIENT_INITIATED) {
        // Client-initiated disconnect means our own code triggered it (explicit
        // leave, force-move token swap, auto-rejoin, admin/AFK kick handler).
        // Every caller clears state before firing — a second cleanup here bumps
        // _joinGeneration and races any in-flight join (force-move repro).
        return;
      }

      // DUPLICATE_IDENTITY: the SFU saw a second connection with our identity — the SDK's own full
      // reconnect, or another app of the user joining. The server says which; without the
      // capability it is rejoined as before, which is the device ping-pong.

      // Server-initiated or SDK-internal disconnect while user was in voice.
      if (currentVoiceChannelId) {
        if (rejoinBudget.canTryChannel(voice.voiceRoomName)) {
          const channelToRejoin = currentVoiceChannelId;

          const removedBySFU =
            reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.ROOM_DELETED;
          const stillHere = () => stillInJoin(channelToRejoin, voice.voiceJoinId);
          void recoverChannel(channelToRejoin, stillHere, removedBySFU).then((tokenResp) => {
            if (!stillHere() || tokenResp === "settled") return;
            if (tokenResp && _wsSend && rejoinBudget.takeChannel(voice.voiceRoomName, tokenResp.room_name) &&
                useVoiceStore.getState().applyVoiceToken(channelToRejoin, tokenResp)) {
              sendReassert(channelToRejoin);
            } else {
              useToastStore.getState().addToast("error", t("youWereDisconnected"), 6000);
              dropCallForGood(channelToRejoin, leaveVoiceChannel);
            }
          });
          return;
        }
      }

      // Unrecoverable drop (rejoin exhausted).
      if (currentVoiceChannelId) {
        useToastStore.getState().addToast("error", t("youWereDisconnected"), 6000);
        dropCallForGood(currentVoiceChannelId, leaveVoiceChannel);
        return;
      }
      leaveVoiceChannel();
    },
    [isNativeVoice, leaveVoiceChannel, rejoinBudget, t, callTarget, livekitToken]
  );

  /**
   * Native voice (mobile) counterpart of handleDisconnected. The native SDK reports a
   * drop only after its own reconnects are exhausted or the server removed us.
   * Same rejoin policy, but the reconnect is an explicit native connect with the
   * refreshed token because the JS LiveKitRoom is never connected in the mobile apps.
   */
  const handleNativeDisconnected = useCallback(
    (error: string) => {
      // The room that reported them is gone; a rejoin reports afresh.
      useVoiceStore.getState().setActiveSpeakers([]);
      const { currentVoiceChannelId, _wsSend, wasReplaced } =
        useVoiceStore.getState();

      if (wasReplaced) {
        useVoiceStore.setState({ wasReplaced: false });
        return;
      }

      // Store already left (explicit leave raced the native callback).
      if (!currentVoiceChannelId) return;

      rejoinBudget.disconnected();
      const { voiceJoinId, voiceRoomName } = useVoiceStore.getState();
      if (rejoinBudget.canTryChannel(voiceRoomName)) {
        const channelToRejoin = currentVoiceChannelId;
        const stillHere = () => stillInJoin(channelToRejoin, voiceJoinId);
        // Native does not report a reason. Always check for removal.
        recoverChannel(channelToRejoin, stillHere, true)
          .then(async (tokenResp) => {
            if (!stillHere() || tokenResp === "settled") return true;
            if (!tokenResp || !_wsSend || !rejoinBudget.takeChannel(voiceRoomName, tokenResp.room_name)) return false;
            if (!useVoiceStore.getState().applyVoiceToken(channelToRejoin, tokenResp)) return true;
            const { isMuted, isDeafened, e2eePassphrase } = useVoiceStore.getState();
            const connected = await nativeVoiceConnect(tokenResp.url, tokenResp.token, isMuted, isDeafened, e2eePassphrase, tokenResp.move_key ?? null);
            if (!stillHere()) return true;
            if (!connected) return false;
            sendReassert(channelToRejoin);
            // The JS room never connects in the mobile apps, so the native connect is this path's "connected".
            rejoinBudget.connected();
            useVoiceStore.getState().clearVoiceReconnecting();
            return true;
          })
          // Replaced by a switch or a move meanwhile: that one is the call now.
          .catch((err: unknown) => isNativeVoiceReplaced(err) || !stillHere())
          .then((rejoined) => {
            if (rejoined || !stillHere()) return;
            useToastStore.getState().addToast("error", t("youWereDisconnected"), 6000);
            dropCallForGood(channelToRejoin, leaveVoiceChannel);
          });
        return;
      }

      console.error("[VoiceProvider] native voice dropped:", error);
      useToastStore.getState().addToast("error", t("youWereDisconnected"), 6000);
      dropCallForGood(currentVoiceChannelId, leaveVoiceChannel);
    },
    [leaveVoiceChannel, rejoinBudget, t]
  );

  useEffect(() => {
    if (!isNativeVoice || !isInVoice) return;
    const disposers: (() => void)[] = [];
    let cancelled = false;
    const keep = (dispose: () => void) => {
      if (cancelled) dispose();
      else disposers.push(dispose);
    };
    void onNativeVoiceDisconnected(handleNativeDisconnected).then(keep);
    // Who is talking: everywhere else the JS room reports it, and in the mobile apps that room never connects.
    void onNativeVoiceActiveSpeakers(useVoiceStore.getState().setActiveSpeakers).then(keep);
    // The engine follows a server move by itself (it may be the only part awake); the page catches up.
    void onNativeVoiceMoved((move) => adoptNativeVoiceMove(move, sendReassert)).then(keep);
    void onNativeVoiceMoveFailed((move) => nativeVoiceMoveFailed(move, sendReassert)).then(keep);
    // iOS shows channel voice to CallKit as a call: its screen can end it or mute it.
    void onNativeVoiceEndedBySystem(() => {
      const channelId = useVoiceStore.getState().currentVoiceChannelId;
      if (channelId) dropCallForGood(channelId, leaveVoiceChannel, "ended_by_system");
    }).then(keep);
    void onNativeVoiceMutedBySystem(followSystemMute).then(keep);
    return () => {
      cancelled = true;
      disposers.forEach((dispose) => dispose());
    };
  }, [isNativeVoice, isInVoice, handleNativeDisconnected, leaveVoiceChannel]);

  const handleError = useCallback(
    (err: Error) => {
      console.error("[VoiceProvider] LiveKit error:", callTarget ? err.name : err);
      connectWatchRef.current?.failed(err);

      // Connection errors are transient failed (re)connect attempts — the SDK's
      // reconnection and handleDisconnected's auto-rejoin recover them. Toasting
      // each one spammed the user mid-session while audio kept working. A single
      // terminal toast is shown from handleDisconnected only when recovery fails.
      const isConnectionError =
        err.name === "ConnectionError" ||
        /could not establish|client initiated/i.test(err.message ?? "");
      if (isConnectionError) {
        if (callTarget && !roomConnectedRef.current) handleDisconnected();
        return;
      }

      useToastStore.getState().addToast("error", t("livekitConnectionError"), 8000);
    },
    [t, callTarget, handleDisconnected]
  );

  // Read once per connection. LiveKit builds a new Room whenever its options change, so a mic or
  // share-quality change mid-call used to drop the whole call: the mic now moves with
  // switchActiveDevice (useSavedAudioDevices), and share encoding is given per share.
  // Prepare the room while admission is pending. The SDK replaces its
  // Room when options change; a retry must not race a second connection.
  const prepareRoom = isConnected || !!callTarget;
  const audioCaptureDefaults: AudioCaptureOptions | undefined = useMemo(() => {
    if (!prepareRoom) return undefined;
    const inputDevice = useVoiceStore.getState().inputDevice;
    // Before names are visible a stored id may belong to a different machine.
    // The publication listener verifies the actual capture once permission is granted.
    const deviceId = micDeviceConstraint(useAudioDeviceStore.getState().devices, inputDevice) ?? inputDevice;
    return {
      channelCount: 1,
      noiseSuppression: true,
      autoGainControl: true,
      echoCancellation: true,
      ...(deviceId ? { deviceId } : {}),
    };
  }, [prepareRoom]);

  // Attach E2EE config when passphrase + worker are available
  const roomOptions: RoomOptions | undefined = useMemo(() => {
    if (!prepareRoom) return undefined;

    const base: RoomOptions = {
      audioCaptureDefaults,
      webAudioMix: true,
      // adaptiveStream: SFU sends lower quality layer when subscriber viewport is small.
      // Without this, full-res is sent regardless of viewer size → bandwidth waste → packet loss.
      adaptiveStream: true,
      // dynacast: Pauses video encoding when no subscriber is watching a track.
      // Saves upstream bandwidth when e.g. screen share has 0 viewers.
      dynacast: true,
    };

    if (e2eePassphrase && e2eeWorker) {
      base.e2ee = {
        keyProvider,
        worker: e2eeWorker,
      };
    }

    return base;
  }, [prepareRoom, audioCaptureDefaults, e2eePassphrase, keyProvider, e2eeWorker]);

  // LiveKitRoom always rendered — connect prop toggles connection.
  // display:contents makes wrapper invisible to flex/grid layout.
  return (
    <LiveKitRoom
      serverUrl={livekitUrl || "wss://placeholder.invalid"}
      token={livekitToken || ""}
      connect={isConnected}
      audio={false}
      video={false}
      options={roomOptions}
      // Subscriptions are managed explicitly in VoiceStateManager.
      connectOptions={{ autoSubscribe: false }}
      onConnected={handleConnected}
      onDisconnected={handleDisconnected}
      onError={handleError}
      // Encryption errors are logged, recovered and toasted in one place: useRecoverUndecryptableTracks.
      style={{ display: "contents" }}
    >
      {isConnected && !isNativeVoice && <RoomAudioRenderer />}
      {isConnected && !isNativeVoice && <VoiceStateManager />}
      {isConnected && <RoomMedia />}
      {!isNativeVoice && <VoiceRoomControlBridge />}
      {isInVoice && isNativeVoice && <NativeVoiceStateSync />}
      {isNativeVoice && (
        <>
          <NativeDirectCall connected={handleConnected} dropped={handleDisconnected} />
          {isInVoice && <NativeRoomCamera />}
        </>
      )}
      {hasVoiceTarget && isCapacitor() && <PhoneScreenShareSync />}
      {children}
    </LiveKitRoom>
  );
}

export default VoiceProvider;
