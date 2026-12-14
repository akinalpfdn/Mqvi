/**
 * The media half of a p2p call. The store keeps the call state and signalling; media stays
 * peer to peer. Web runs RTCPeerConnection; the mobile apps run native WebRTC (iOS for CallKit's
 * sake, Android so the call survives the screen going off).
 */

import type { P2PCallType } from "../types";
import type { RecoveryConnectionState } from "./IceRecovery";
import type { WatchedMic } from "../audio/silentCaptureMonitor";

export type CallDescription = { type: "offer" | "answer"; sdp: string };

export type CameraFacing = "front" | "back";

export type CallEngineEvents = {
  /** Local SDP is ready and must be signalled to the peer. */
  onLocalDescription(desc: CallDescription): void;
  /** A local ICE candidate is ready and must be signalled to the peer. */
  onIceCandidate(candidate: RTCIceCandidateInit): void;
  /** Remote media for the UI. Null on an engine that renders natively. */
  onRemoteStream(stream: MediaStream | null): void;
  /** Whether the peer is sending video. The only signal a natively-rendered call can give. */
  onRemoteVideo(available: boolean): void;
  /** Whether our own camera is publishing. A denied camera must not leave the button lit. */
  onLocalVideo(available: boolean): void;
  /** Local media for the self-preview. Null on an engine that renders natively. */
  onLocalStream(stream: MediaStream | null): void;
  /** A native engine opened the microphone itself (it never gives the page a stream). */
  onMediaStarted?(): void;
  /** This side cannot restart ICE itself (only the offerer can) and asks the peer to. */
  onIceRestartNeeded(): void;
  /** Screen sharing stopped outside the app's controls (the browser's own stop button). */
  onScreenShareEnded(): void;
  /** Mirror transport state in the call UI without owning recovery. */
  onConnectionState?(state: RecoveryConnectionState): void;
  /** Recovery is exhausted — the call cannot be saved and must end. */
  onConnectionLost(): void;
  /** The peer said goodbye over the media path; faster than the server, and it works while the
   * server cannot reach a suspended page. */
  onPeerHungUp(): void;
  /** The microphone went away and no other could be opened: the call is still up, but silent. */
  onMicrophoneLost?(): void;
};

export type CallEngineStart = {
  callId: string;
  callType: P2PCallType;
  /** The offerer drives negotiation and owns ICE restarts. */
  isCaller: boolean;
  /** This side's key to hang up without the socket (the native layer, page suspended). */
  endKey?: string;
  /** How often the native layer says the media still runs while the page is frozen; the server's. */
  keepAliveMs?: number;
};

export type TakeOverCall = { callId: string; isCaller: boolean; state: RecoveryConnectionState };

export interface CallMediaEngine {
  /** The engine draws the video itself; the call screen only reports where the boxes are. */
  readonly rendersVideoNatively: boolean;

  /** Caller: acquires media and offers. Receiver: prepares, then waits for the offer. */
  start(opts: CallEngineStart): Promise<void>;
  /** A remote offer — initial or renegotiation. Answers through onLocalDescription. */
  acceptRemoteOffer(sdp: string): Promise<void>;
  acceptRemoteAnswer(sdp: string): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  setMicEnabled(enabled: boolean): void;
  /** The peer's volume, 0–200%. Only an engine that plays the audio itself applies it; the web
   * engine's audio goes through P2PAudioSink, which reads the store. */
  setRemoteVolume(percent: number): void;
  /** Silences the peer while deafened, keeping the volume setting for after. Like the volume, only
   * an engine that plays the audio itself applies it; P2PAudioSink reads it from the store. */
  setDeafened(deafened: boolean): void;
  /** Returns the camera state actually reached, so the store never claims more than happened. */
  setVideoEnabled(enabled: boolean): Promise<boolean>;
  /** Returns where it ended up, or null when there is nothing to flip to. */
  switchCamera(): Promise<CameraFacing | null>;
  startScreenShare(): Promise<boolean>;
  stopScreenShare(): void;
  /** Offerer-side ICE restart, triggered by the peer's request. */
  restartIce(): void;
  /** This side's socketless hang-up key, when it arrives after the start. Unused on the web. */
  setEndKey(endKey: string, keepAliveMs?: number): void;
  /**
   * Takes over a call a previous page ran, starting nothing: its media never stopped. Resolves
   * false where there is no such call to take (the web engine's media dies with its page).
   */
  takeOver(call: TakeOverCall): Promise<boolean>;
  /**
   * The socket was replaced, and whatever negotiation was in flight may have died with the old
   * one. Re-sends an unanswered offer, asks for an offer that never came, or recovers ICE.
   */
  resync(): void;
  /** Releases the microphone, camera and connection. Safe to call twice. */
  close(): void;
  /** Moves the call to the microphone chosen in voice settings when it is somewhere else. Only an
   * engine that opens the microphone in the page has it. */
  followInputDevice?(): void;
  /** The call's microphone, for the silent-capture monitor; the same engines only. */
  watchedMicrophone?(): WatchedMic;
  /** Speech levels of what is sent and received, for the speaking rings; the same engines only. */
  audioLevels?(): Promise<CallAudioLevels>;
  /** How often to ask for them; each ask costs a stats report (and a native bridge call). */
  readonly audioLevelPollMs?: number;
}

/** Linear 0–1 audio levels as WebRTC reports them; null where the browser reports none. */
export type CallAudioLevels = { local: number | null; remote: number | null };
