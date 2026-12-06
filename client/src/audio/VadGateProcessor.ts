/**
 * VadGateProcessor — Standalone energy-based VAD gate TrackProcessor.
 *
 * Implements LiveKit's TrackProcessor<Track.Kind.Audio>.
 * Used when noise reduction is OFF but micSensitivity slider should still work.
 *
 * - NR ON  -> RNNoiseProcessor (ML denoising + VAD gate included)
 * - NR OFF -> VadGateProcessor (VAD gate only, no denoising)
 *
 * Pipeline: Mic Track -> MediaStreamSource -> VadGateNode -> MediaStreamDestination
 *
 * When micSensitivity is 100 (gate disabled), VoiceStateManager skips
 * applying this processor entirely to avoid unnecessary overhead.
 */

import { Track } from "livekit-client";
import type { TrackProcessor, AudioProcessorOptions } from "livekit-client";

import vadGateWorkletPath from "./vadGateWorklet.js?url";
import { sensitivityToThreshold } from "./micSensitivity";
import { MIC_TRACE_ENABLED, describeCapture, micTrace } from "./micTrace";

/** AudioWorklet registration cache — prevents duplicate addModule() calls per AudioContext. */
const registeredContexts = new WeakMap<AudioContext, Promise<void>>();

function ensureWorkletRegistered(ctx: AudioContext): Promise<void> {
  let p = registeredContexts.get(ctx);
  if (!p) {
    p = ctx.audioWorklet.addModule(vadGateWorkletPath);
    registeredContexts.set(ctx, p);
  }
  return p;
}

class VadGateProcessor
  implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions>
{
  name = "vad-gate-standalone";
  processedTrack?: MediaStreamTrack;

  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private vadGateNode: AudioWorkletNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  /** The context init built on: LiveKit's restart passes none (see restart). */
  private context: AudioContext | null = null;

  private initialSensitivity: number;
  private initialInputVolume: number;

  constructor(micSensitivity = 50, inputVolume = 100) {
    this.initialSensitivity = micSensitivity;
    this.initialInputVolume = inputVolume;
  }

  /**
   * The raw microphone track this processor reads. LiveKit's `mediaStreamTrack` returns the
   * processed output once a processor is attached, but the OS mutes and ends the capture track —
   * mic-health has to watch this one.
   */
  get captureTrack(): MediaStreamTrack | undefined {
    return this.sourceNode?.mediaStream.getAudioTracks()[0];
  }

  /** The audio context the processor runs in; silence comes out while it is not running. */
  get audioContext(): BaseAudioContext | undefined {
    return this.sourceNode?.context;
  }

  /** Builds the audio graph (VAD gate only, no ML denoising — much lighter than RNNoiseProcessor). */
  async init(opts: AudioProcessorOptions): Promise<void> {
    const { audioContext, track } = opts;
    this.context = audioContext;

    await ensureWorkletRegistered(audioContext);

    const inputStream = new MediaStream([track]);
    this.sourceNode = audioContext.createMediaStreamSource(inputStream);

    // Input volume GainNode — applied before VAD gate processing
    this.gainNode = audioContext.createGain();
    this.gainNode.gain.value = this.initialInputVolume / 100;
    this.gainNode.channelCount = 1;
    this.gainNode.channelCountMode = "explicit";
    this.gainNode.channelInterpretation = "speakers";

    this.vadGateNode = new AudioWorkletNode(audioContext, "vad-gate-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    this.setMicSensitivity(this.initialSensitivity);

    this.destinationNode = audioContext.createMediaStreamDestination();
    this.destinationNode.channelCount = 1;
    this.destinationNode.channelCountMode = "explicit";
    this.destinationNode.channelInterpretation = "speakers";

    this.sourceNode.connect(this.gainNode);
    this.gainNode.connect(this.vadGateNode);
    this.vadGateNode.connect(this.destinationNode);

    this.processedTrack = this.destinationNode.stream.getAudioTracks()[0];
  }

  /** As DenoiseProcessorBase.restart: LiveKit passes the new track and no audioContext. */
  async restart(opts: AudioProcessorOptions): Promise<void> {
    const audioContext = opts.audioContext ?? this.context;
    if (MIC_TRACE_ENABLED) {
      micTrace("processor_restart", { name: this.name, contextGiven: !!opts.audioContext, capture: describeCapture(opts.track) });
    }
    if (!audioContext) throw new Error(`${this.name}: restarted before it was initialised`);
    await this.destroy();
    try {
      await this.init({ ...opts, audioContext });
    } catch (err) {
      micTrace("processor_restart_error", { name: this.name, error: String(err) });
      throw err;
    }
    micTrace("processor_restarted", { name: this.name, processedTrackId: this.processedTrack?.id ?? null, contextState: audioContext.state });
  }

  /** Updates VAD gate threshold. Same API as RNNoiseProcessor for uniform usage. */
  setMicSensitivity(sensitivity: number): void {
    this.initialSensitivity = sensitivity;
    if (this.vadGateNode) {
      const threshold = sensitivityToThreshold(sensitivity);
      this.vadGateNode.port.postMessage({ threshold });
    }
  }

  /** Updates input volume gain. 100 = unity, 200 = 2x amplification. */
  setInputVolume(volume: number): void {
    this.initialInputVolume = volume;
    if (this.gainNode) {
      this.gainNode.gain.value = volume / 100;
    }
  }

  async destroy(): Promise<void> {
    try { this.sourceNode?.disconnect(); } catch { /* already disconnected */ }
    try { this.gainNode?.disconnect(); } catch { /* already disconnected */ }
    try { this.vadGateNode?.disconnect(); } catch { /* already disconnected */ }
    try { this.destinationNode?.disconnect(); } catch { /* already disconnected */ }

    this.sourceNode = null;
    this.gainNode = null;
    this.vadGateNode = null;
    this.destinationNode = null;
    this.processedTrack = undefined;
  }
}

export { VadGateProcessor };
