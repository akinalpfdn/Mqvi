/** RTCPeerConnection in the page, for web, Electron and Android. */

import { fetchIceServers } from "../api/calls";
import { waitForVoiceRelease } from "./voiceRelease";
import type { P2PCallType } from "../types";
import { capturesDevice, listsMic, micDeviceConstraint } from "../utils/savedAudioDevice";
import type { WatchedMic } from "../audio/silentCaptureMonitor";
import type {
  CallAudioLevels,
  CallEngineEvents,
  CallEngineStart,
  CallMediaEngine,
  CameraFacing,
} from "./CallMediaEngine";
import {
  DISCONNECT_GRACE_MS,
  DISCONNECT_GRACE_NEGOTIATING_MS,
  IceRecovery,
} from "./IceRecovery";

/** The call's own control channel, agreed by both engines and the native one. */
export const CONTROL_CHANNEL = "mqvi-control";
export const BYE = "bye";
const BYE_FLUSH_MS = 250;

/** One camera track facing the given way, or null when it will not open. */
async function openCamera(facing: CameraFacing): Promise<MediaStreamTrack | null> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: facing === "front" ? "user" : "environment",
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 },
      },
    });
    return stream.getVideoTracks()[0] ?? null;
  } catch (err) {
    console.error(`[p2p] could not open the ${facing} camera:`, err);
    return null;
  }
}

/**
 * The call's microphone: the one chosen in voice settings, exactly, when the browser lists it;
 * otherwise the system default (see micDeviceConstraint — asked for as a preference, Chrome opens the
 * system default whichever mic was named).
 */
async function microphoneConstraints(inputDevice: string): Promise<MediaTrackConstraints> {
  const devices = inputDevice ? await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]) : [];
  const deviceId = micDeviceConstraint(devices, inputDevice);
  return {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    ...(deviceId ? { deviceId } : {}),
  };
}

/** Opens the call's media; a chosen mic that is listed but will not open gives way to the default. */
async function openWithMicrophone(audio: MediaTrackConstraints, video: MediaTrackConstraints | false): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio, video });
  } catch (err) {
    if (!audio.deviceId) throw err;
    console.warn("[p2p] The chosen microphone did not open, using the default:", err);
    const anyMicrophone = { ...audio };
    delete anyMicrophone.deviceId;
    return navigator.mediaDevices.getUserMedia({ audio: anyMicrophone, video });
  }
}

async function getMediaStream(callType: P2PCallType, inputDevice: string): Promise<MediaStream> {
  // Channel voice in the Android app runs natively and may still hold the mic it is releasing.
  await waitForVoiceRelease();
  return openWithMicrophone(
    await microphoneConstraints(inputDevice),
    callType === "video" ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } : false
  );
}

/** How long a screen share waits for the renegotiation that adds its video. */
const RENEGOTIATION_WAIT_MS = 10_000;

/** "balanced" degradation on video senders — FPS and resolution degrade proportionally. */
function applyDegradationPreference(pc: RTCPeerConnection): void {
  for (const sender of pc.getSenders()) {
    if (sender.track?.kind !== "video") continue;
    const params = sender.getParameters();
    params.degradationPreference = "balanced";
    sender.setParameters(params).catch((err) => {
      console.warn("[p2p] Failed to set degradationPreference:", err);
    });
  }
}

export type WebCallEngineOptions = {
  /** The microphone chosen in voice settings, read when one is opened; "" for the system's. */
  inputDevice?: () => string;
};

export class WebCallEngine implements CallMediaEngine {
  readonly rendersVideoNatively = false;

  private readonly events: CallEngineEvents;
  private readonly inputDevice: () => string;

  private pc: RTCPeerConnection | null = null;
  /** Serializes incoming offers; see acceptRemoteOffer. */
  private offerChain: Promise<void> = Promise.resolve();
  /** Whether the microphone should send. Held here because the call can be muted before the
   * stream exists, and the stream is born with its tracks enabled. */
  private micEnabled = true;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private screenSender: RTCRtpSender | null = null;
  private screenTrack: MediaStreamTrack | null = null;
  /** Carries the goodbye, so a hang-up reaches the peer even when the server cannot. */
  private control: RTCDataChannel | null = null;
  private watchedRemoteTrack: MediaStreamTrack | null = null;

  private opts: CallEngineStart | null = null;
  private closed = false;

  /** Candidates that arrived before the remote description; flushed once it is set. */
  private pendingCandidates: RTCIceCandidateInit[] = [];

  private makingOffer = false;
  private facing: CameraFacing = "front";
  /** One microphone change at a time: a headset connecting fires devicechange several times. */
  private micChain: Promise<void> = Promise.resolve();
  private listensForDevices = false;
  private readonly onDeviceChange = () => this.followInputDevice();
  private readonly recovery: IceRecovery;

  constructor(events: CallEngineEvents, options: WebCallEngineOptions = {}) {
    this.events = events;
    this.inputDevice = options.inputDevice ?? (() => "");
    this.recovery = new IceRecovery({
      isCaller: () => this.opts?.isCaller ?? false,
      isAlive: () => !this.closed && this.pc !== null,
      isConnected: () => this.pc?.connectionState === "connected",
      // A negotiation in flight has further to travel before it can recover.
      gracePeriodMs: () =>
        this.pc && this.pc.signalingState !== "stable"
          ? DISCONNECT_GRACE_NEGOTIATING_MS
          : DISCONNECT_GRACE_MS,
      applyIceServers: (servers) => {
        const pc = this.pc;
        if (!pc) return;
        try {
          // Spread the current configuration so only iceServers changes.
          pc.setConfiguration({ ...pc.getConfiguration(), iceServers: servers });
        } catch (err) {
          console.error("[p2p] setConfiguration during recovery failed:", err);
        }
      },
      restartIce: () => {
        const pc = this.pc;
        if (!pc) return;
        // An unanswered offer blocks a restart until the answer comes; it may have been lost on
        // the way, so send it again instead.
        if (this.resendPendingOffer()) return;
        try {
          pc.restartIce();
        } catch (err) {
          console.error("[p2p] restartIce error:", err);
        }
      },
      requestRestart: () => this.events.onIceRestartNeeded(),
      onGiveUp: () => this.events.onConnectionLost(),
    });
  }

  async start(opts: CallEngineStart): Promise<void> {
    this.opts = opts;
    this.recovery.armFirstConnect();
    if (!opts.isCaller) return; // the receiver builds its connection from the first offer

    const stream = await getMediaStream(opts.callType, this.inputDevice());
    if (this.closed) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.setLocalStream(stream);

    const iceServers = await fetchIceServers();
    if (this.closed) return;

    const pc = this.createPeerConnection(iceServers);
    // addTrack triggers onnegotiationneeded, which creates the offer. No explicit
    // createOffer here, or the peer gets two.
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    applyDegradationPreference(pc);
  }

  /** One offer at a time: two at once each built a connection and opened the microphone. */
  acceptRemoteOffer(sdp: string): Promise<void> {
    const run = this.offerChain.then(() => this.applyRemoteOffer(sdp));
    this.offerChain = run.catch(() => {});
    return run;
  }

  private async applyRemoteOffer(sdp: string): Promise<void> {
    if (this.closed || !this.opts) return;

    let pc = this.pc;
    if (!pc) {
      // Receiver's first offer. The call is active by now, so the ICE endpoint's gate
      // passes; on failure we continue STUN-only rather than drop the call.
      const iceServers = await fetchIceServers();
      if (this.closed) return;
      pc = this.createPeerConnection(iceServers);

      if (!this.localStream) {
        try {
          const stream = await getMediaStream(this.opts.callType, this.inputDevice());
          if (this.closed) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          this.setLocalStream(stream);
        } catch (err) {
          // Answering without a microphone leaves a connected call nobody can hear, so
          // the call ends instead of pretending to work.
          console.error("[p2p] Failed to get media for the incoming call:", err);
          this.events.onConnectionLost();
          return;
        }
      }
      const stream = this.localStream;
      if (stream) {
        for (const track of stream.getTracks()) pc.addTrack(track, stream);
      }
      applyDegradationPreference(pc);
    }

    // Both sides offered at once. The caller's offer wins: it ignores this one, and the receiver
    // drops its own and answers the caller's; its change is offered again once stable.
    const collision = this.makingOffer || pc.signalingState !== "stable";
    if (collision && this.opts.isCaller) return;
    if (pc.signalingState === "have-local-offer") {
      await pc.setLocalDescription({ type: "rollback" });
      if (this.closed || this.pc !== pc) return;
    }

    await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp }));
    if (this.closed || this.pc !== pc) return;
    await this.flushCandidates(pc);

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    // Only the connection this call still holds may answer.
    if (this.closed || this.pc !== pc || !answer.sdp) return;
    this.events.onLocalDescription({ type: "answer", sdp: answer.sdp });
  }

  async acceptRemoteAnswer(sdp: string): Promise<void> {
    const pc = this.pc;
    if (!pc || this.closed) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp }));
    } catch (err) {
      // Glare or a late answer against an already-stable state.
      console.warn("[p2p] Could not set remote answer (state:", pc.signalingState, "):", err);
      return;
    }
    if (this.closed) return;
    await this.flushCandidates(pc);
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (this.closed) return;
    const pc = this.pc;
    // addIceCandidate throws InvalidStateError while there is no remote description.
    if (!pc || !pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await pc.addIceCandidate(new RTCIceCandidate(candidate));
  }

  /**
   * Puts the call on the microphone chosen in voice settings — or, on "Default", on the system's
   * current default — when the capture is somewhere else: chosen mid-call, plugged in after the call
   * began, a new default (a headset connecting). By group, as useSavedAudioDevices: a capture opened
   * on the default is reported as "default" with its device's group.
   */
  followInputDevice(): void {
    this.micChain = this.micChain.then(async () => {
      const capture = this.localStream?.getAudioTracks()[0];
      if (this.closed || !capture) return;
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
      const chosen = this.inputDevice() || "default";
      // Not plugged in: the call stays on the default until it is.
      const target = listsMic(devices, chosen) ? chosen : "default";
      if (await capturesDevice(capture.getSettings(), target, () => Promise.resolve(devices))) return;
      await this.reopenMicrophone(true);
    }).catch((err: unknown) => {
      console.error("[p2p] Could not follow the chosen microphone:", err);
    });
  }

  /** The call's microphone, for the silent-capture monitor. */
  watchedMicrophone(): WatchedMic {
    return {
      isActive: () => !this.closed && this.pc?.connectionState === "connected",
      capture: () => this.localStream?.getAudioTracks()[0],
      isMuted: () => !this.micEnabled,
      // The monitor tells the user itself, after its last try; no toast per try.
      reopen: () => {
        const reopened = this.micChain.then(() => this.reopenMicrophone(false));
        this.micChain = reopened.then(() => undefined, () => undefined);
        return reopened;
      },
    };
  }

  /**
   * What is sent and what is received, as WebRTC measures it: the received level from the RTP audio
   * level each packet carries, the sent one from the microphone source's stats. No audio context of
   * our own, so nothing opens an output (a Bluetooth headset's) to measure it.
   */
  async audioLevels(): Promise<CallAudioLevels> {
    const pc = this.pc;
    if (this.closed || !pc) return { local: null, remote: null };
    const receiver = pc.getReceivers().find((r) => r.track?.kind === "audio");
    const remote = receiver?.getSynchronizationSources?.()[0]?.audioLevel ?? null;
    let local: number | null = null;
    const report = await pc.getStats().catch(() => null);
    report?.forEach((stat: { type?: string; kind?: string; audioLevel?: number }) => {
      if (stat.type === "media-source" && stat.kind === "audio" && typeof stat.audioLevel === "number") local = stat.audioLevel;
    });
    return { local, remote };
  }

  setMicEnabled(enabled: boolean): void {
    this.micEnabled = enabled;
    if (!this.localStream) return;
    for (const track of this.localStream.getAudioTracks()) track.enabled = enabled;
  }

  /** P2PAudioSink plays the remote stream and applies the volume from the store. */
  setRemoteVolume(): void {}

  /** P2PAudioSink silences the remote audio from the store's deafen state. */
  setDeafened(): void {}

  async setVideoEnabled(enabled: boolean): Promise<boolean> {
    const pc = this.pc;
    const stream = this.localStream;
    if (!pc || !stream) return false;

    const existing = stream.getVideoTracks()[0];
    if (!enabled) {
      for (const track of stream.getVideoTracks()) track.enabled = false;
      return false;
    }
    if (existing) {
      existing.enabled = true;
      return true;
    }
    try {
      const videoStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      });
      if (this.closed) {
        videoStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const videoTrack = videoStream.getVideoTracks()[0];
      stream.addTrack(videoTrack);
      // A camera lost in a failed switch left its sender sending nothing; reuse it, or a second
      // video line would be negotiated next to a dead one.
      const idle = pc
        .getTransceivers()
        .find((t) => t.receiver.track.kind === "video" && !t.sender.track && t.currentDirection !== "recvonly");
      if (idle) {
        try {
          await idle.sender.replaceTrack(videoTrack);
        } catch (err) {
          // A call closed meanwhile; the camera must not stay on.
          stream.removeTrack(videoTrack);
          videoTrack.stop();
          throw err;
        }
        return true;
      }
      // addTrack triggers onnegotiationneeded, which renegotiates.
      pc.addTrack(videoTrack, stream);
      return true;
    } catch (err) {
      console.error("[p2p] Failed to get video:", err);
      return false;
    }
  }

  /**
   * Most phones cannot open two cameras at once, so the one in use is stopped before the other is
   * asked for; if the other will not open, the first comes back. The picture goes dark for the
   * moment in between, which beats a button that silently does nothing.
   */
  async switchCamera(): Promise<CameraFacing | null> {
    const pc = this.pc;
    const stream = this.localStream;
    if (!pc || !stream || this.closed) return null;

    const sender = pc.getSenders().find((s) => s.track?.kind === "video");
    const previous = stream.getVideoTracks()[0];
    if (!sender || !previous) return null;

    const from = this.facing;
    const to: CameraFacing = from === "front" ? "back" : "front";
    stream.removeTrack(previous);
    previous.stop();

    let facing: CameraFacing = to;
    let track = await openCamera(to);
    if (!track) {
      // One camera, or the other is busy: the call keeps the one it had.
      facing = from;
      track = await openCamera(from);
    }
    if (this.closed || this.pc !== pc) {
      track?.stop();
      return null;
    }
    // While a screen is shared the sender carries the screen; the camera waits in the stream,
    // where stopping the share picks it up.
    const sharing = this.screenTrack !== null;
    if (!track) {
      // Neither camera would open again: say so, rather than show a live button over nothing.
      if (!sharing) await sender.replaceTrack(null).catch(() => {});
      this.events.onLocalVideo(false);
      return null;
    }
    if (sharing) {
      stream.addTrack(track);
      this.facing = facing;
      return facing === to ? to : null;
    }

    // replaceTrack swaps the outgoing picture without renegotiating. A call closed meanwhile
    // makes it throw; the new camera must be stopped either way or its light stays on.
    try {
      await sender.replaceTrack(track);
    } catch (err) {
      track.stop();
      if (!this.closed) console.error("[p2p] camera switch failed:", err);
      return null;
    }
    if (this.closed || this.pc !== pc) {
      track.stop();
      return null;
    }
    stream.addTrack(track);
    this.facing = facing;
    return facing === to ? to : null;
  }


  async startScreenShare(): Promise<boolean> {
    const pc = this.pc;
    if (!pc || this.closed) return false;

    let screenStream: MediaStream;
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } },
      });
    } catch (err) {
      console.error("[p2p] Screen share error:", err);
      return false;
    }

    const screenTrack = screenStream.getVideoTracks()[0];
    if (this.closed || this.pc !== pc) {
      screenTrack.stop();
      return false;
    }

    let videoSender = pc.getSenders().find((s) => s.track?.kind === "video") ?? null;
    if (!videoSender) {
      // Voice-only call: add a video transceiver and wait for the renegotiation it triggers
      // to complete. Two phases — leaving "stable", then returning to it.
      const transceiver = pc.addTransceiver("video", { direction: "sendrecv" });
      videoSender = transceiver.sender;
      if (!(await this.waitForRenegotiation(pc))) {
        screenTrack.stop();
        return false;
      }
    }

    if (this.closed || this.pc !== pc) {
      screenTrack.stop();
      return false;
    }

    try {
      await videoSender.replaceTrack(screenTrack);
    } catch (err) {
      screenTrack.stop(); // a call closed meanwhile; do not leave the screen being captured
      if (!this.closed) console.error("[p2p] screen share failed:", err);
      return false;
    }
    if (this.closed || this.pc !== pc) {
      screenTrack.stop();
      return false;
    }
    const params = videoSender.getParameters();
    params.degradationPreference = "balanced";
    await videoSender.setParameters(params).catch(() => {});

    this.screenSender = videoSender;
    this.screenTrack = screenTrack;
    // The browser's own "stop sharing" control ends the track without telling the app.
    screenTrack.onended = () => {
      if (this.screenTrack !== screenTrack) return;
      this.stopScreenShare();
      this.events.onScreenShareEnded();
    };
    return true;
  }

  stopScreenShare(): void {
    const sender = this.screenSender;
    this.screenSender = null;
    const track = this.screenTrack;
    this.screenTrack = null;
    if (track) {
      track.onended = null;
      track.stop();
    }
    if (sender) {
      const camera = this.localStream?.getVideoTracks()[0] ?? null;
      sender.replaceTrack(camera).catch(() => {});
    }
  }

  restartIce(): void {
    this.recovery.start(true);
  }

  setEndKey(): void {}

  async takeOver(): Promise<boolean> {
    return false;
  }

  private sayBye(): boolean {
    if (this.control?.readyState !== "open") return false;
    try {
      this.control.send(BYE);
      return true;
    } catch {
      return false; // closing under us; the peer learns from the server or the connection
    }
  }

  resync(): void {
    if (this.closed) return;
    const pc = this.pc;
    if (!pc) {
      // The receiver builds its connection from the offer, which may have gone to the dead socket.
      if (this.opts && !this.opts.isCaller) this.events.onIceRestartNeeded();
      return;
    }
    if (this.resendPendingOffer()) return;
    if (pc.connectionState !== "connected") this.recovery.start();
  }

  private resendPendingOffer(): boolean {
    const pc = this.pc;
    const pending = pc?.signalingState === "have-local-offer" ? pc.localDescription : null;
    if (!pending?.sdp || this.makingOffer) return false;
    this.events.onLocalDescription({ type: "offer", sdp: pending.sdp });
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.recovery.dispose();

    const pc = this.pc;
    const sentBye = this.sayBye();
    if (pc) {
      for (const sender of pc.getSenders()) sender.track?.stop();
      for (const receiver of pc.getReceivers()) receiver.track?.stop();
    }
    for (const track of this.localStream?.getTracks() ?? []) track.stop();
    for (const track of this.remoteStream?.getTracks() ?? []) track.stop();
    if (this.listensForDevices) navigator.mediaDevices?.removeEventListener("devicechange", this.onDeviceChange);
    this.screenTrack?.stop();
    this.screenTrack = null;
    this.screenSender = null;
    // The goodbye needs a moment on the wire; the media above has already stopped.
    if (sentBye) setTimeout(() => pc?.close(), BYE_FLUSH_MS);
    else pc?.close();
    this.pc = null;
    this.control = null;
    this.localStream = null;
    this.remoteStream = null;
    this.pendingCandidates = [];
  }

  // ─── internals ───

  /** The mute events say the peer stopped sending; a remote track's `enabled` is ours, not theirs. */
  private watchRemoteVideo(stream: MediaStream): void {
    const track = stream.getVideoTracks()[0];
    if (!track) {
      this.events.onRemoteVideo(false);
      return;
    }
    if (this.watchedRemoteTrack === track) return;
    this.watchedRemoteTrack = track;

    const report = () => {
      if (this.closed) return;
      this.events.onRemoteVideo(!track.muted && track.readyState === "live");
    };
    track.addEventListener("mute", report);
    track.addEventListener("unmute", report);
    track.addEventListener("ended", report);
    report();
  }

  /** Waits for the renegotiation a new transceiver triggers; false if the call ends or it stalls. */
  private waitForRenegotiation(pc: RTCPeerConnection): Promise<boolean> {
    return new Promise((resolve) => {
      let left = pc.signalingState !== "stable";
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        pc.removeEventListener("signalingstatechange", onChange);
        resolve(ok);
      };
      const onChange = () => {
        if (this.closed || this.pc !== pc || pc.signalingState === "closed") finish(false);
        else if (pc.signalingState !== "stable") left = true;
        else if (left) finish(true);
      };
      // close() does not fire signalingstatechange, so a call ended mid-wait ends here.
      const timer = setTimeout(() => finish(false), RENEGOTIATION_WAIT_MS);
      pc.addEventListener("signalingstatechange", onChange);
    });
  }

  /** An unplugged microphone ends its track; the call carries on with another one. */
  private watchMicrophone(track: MediaStreamTrack): void {
    track.addEventListener("ended", () => {
      this.micChain = this.micChain.then(async () => {
        await this.replaceMicrophone(track);
      });
    }, { once: true });
  }

  /**
   * Opens the microphone again (the chosen one, else the default) in place of the one in use: the
   * old capture is stopped first, as Safari needs, and the new one sent on the same sender.
   */
  private async reopenMicrophone(tellUserIfLost: boolean): Promise<void> {
    const current = this.localStream?.getAudioTracks()[0];
    if (this.closed || !current) return;
    current.stop();
    if (!(await this.replaceMicrophone(current, tellUserIfLost))) throw new Error("no microphone to reopen");
  }

  /** Puts a new microphone in place of one that went away; false when there is none. */
  private async replaceMicrophone(ended: MediaStreamTrack, tellUserIfLost = true): Promise<boolean> {
    if (this.closed) return false;
    let replacement: MediaStreamTrack | undefined;
    try {
      const stream = await openWithMicrophone(await microphoneConstraints(this.inputDevice()), false);
      replacement = stream.getAudioTracks()[0];
    } catch (err) {
      console.error("[p2p] No microphone to replace the one that went away:", err);
    }
    if (!replacement) {
      if (tellUserIfLost) this.events.onMicrophoneLost?.();
      return false;
    }
    if (this.closed) {
      replacement.stop();
      return false;
    }

    replacement.enabled = this.micEnabled;
    // Swapping the outgoing track needs no renegotiation.
    const sender = this.pc?.getSenders().find((s) => s.track === ended || s.track?.kind === "audio");
    try {
      await sender?.replaceTrack(replacement);
    } catch (err) {
      replacement.stop();
      if (this.closed) return false;
      console.error("[p2p] Could not send the replacement microphone:", err);
      if (tellUserIfLost) this.events.onMicrophoneLost?.();
      return false;
    }
    // Ended while the swap was in flight: close() stopped what it found, which may not be this one.
    if (this.closed) {
      replacement.stop();
      return false;
    }
    this.localStream?.removeTrack(ended);
    this.localStream?.addTrack(replacement);
    // A mute or unmute made during the swap reached only the stream's old track.
    replacement.enabled = this.micEnabled;
    this.watchMicrophone(replacement);
    return true;
  }

  private setLocalStream(stream: MediaStream): void {
    if (!this.listensForDevices && navigator.mediaDevices?.addEventListener) {
      this.listensForDevices = true;
      navigator.mediaDevices.addEventListener("devicechange", this.onDeviceChange);
    }
    // A mute made before the stream existed has to reach it, or the microphone goes live under
    // a button that says it is muted.
    for (const track of stream.getAudioTracks()) {
      track.enabled = this.micEnabled;
      this.watchMicrophone(track);
    }
    this.localStream = stream;
    this.events.onLocalStream(stream);
    this.events.onLocalVideo(stream.getVideoTracks().some((track) => track.enabled));
  }

  private async flushCandidates(pc: RTCPeerConnection): Promise<void> {
    if (this.pendingCandidates.length === 0) return;
    const pending = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const candidate of pending) {
      if (this.closed || this.pc !== pc) return;
      // One bad candidate must not cost the rest, or — since this runs before the answer is
      // created — the answer itself.
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn("[p2p] Skipping a candidate the connection rejected:", err);
      }
    }
  }

  private createPeerConnection(iceServers: RTCIceServer[]): RTCPeerConnection {
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;

    // Every callback bails once this connection is no longer the engine's.
    const isCurrent = () => this.pc === pc && !this.closed;

    // Pre-agreed on both sides (id 0), so it needs no announcing; an older peer never opens it.
    const control = pc.createDataChannel(CONTROL_CHANNEL, { negotiated: true, id: 0 });
    control.onmessage = (event) => {
      if (isCurrent() && event.data === BYE) this.events.onPeerHungUp();
    };
    this.control = control;

    pc.onicecandidate = (event) => {
      if (!isCurrent() || !event.candidate) return;
      this.events.onIceCandidate(event.candidate.toJSON());
    };

    pc.ontrack = (event) => {
      if (!isCurrent()) return;
      if (event.streams[0]) {
        this.remoteStream = event.streams[0];
      } else {
        // Mid-call addTransceiver (screen share) arrives with no stream; keep the audio
        // that is already playing.
        const stream = new MediaStream(this.remoteStream ? this.remoteStream.getTracks() : []);
        stream.addTrack(event.track);
        this.remoteStream = stream;
      }
      this.events.onRemoteStream(this.remoteStream);
      this.watchRemoteVideo(this.remoteStream);
    };

    pc.onconnectionstatechange = () => {
      if (!isCurrent()) return;
      this.events.onConnectionState?.(pc.connectionState);
      this.recovery.handleState(pc.connectionState);
    };

    // Sole offer creation point, initial and renegotiation. The makingOffer flag and the
    // signalling-state guard keep simultaneous offers from clobbering the m-line order.
    pc.onnegotiationneeded = async () => {
      if (!isCurrent()) return;
      if (this.makingOffer || pc.signalingState !== "stable") return;
      // The receiver answers first. Its control channel and microphone set this off while the
      // caller's offer is still unanswered, and offering then puts both sides in glare.
      if (!this.opts?.isCaller && !pc.remoteDescription) return;
      try {
        this.makingOffer = true;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (!isCurrent() || !offer.sdp) return;
        this.events.onLocalDescription({ type: "offer", sdp: offer.sdp });
      } catch (err) {
        console.error("[p2p] Renegotiation error:", err);
      } finally {
        this.makingOffer = false;
      }
    };

    return pc;
  }

}
