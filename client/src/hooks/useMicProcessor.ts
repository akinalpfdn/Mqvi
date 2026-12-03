/**
 * useMicProcessor — keeps the microphone track's audio processor (denoiser / gate) in step with the
 * settings, for every mic track the call publishes.
 *
 * Whether a track is processed is read from the track itself. LiveKit destroys the processor with
 * the track when the room disconnects, and the track a rejoin publishes starts without one; a
 * remembered "already applied" left it raw for the rest of the call.
 */
import { useEffect, useRef } from "react";
import { RoomEvent, Track } from "livekit-client";
import type { LocalParticipant, LocalTrackPublication, Room } from "livekit-client";
import type { NoiseReductionMode } from "../stores/slices/voiceSettingsSlice";
import { desiredProcessor, ensureProcessor, type ProcessorKind } from "../audio/micProcessorChoice";

export type AdjustableProcessor = {
  setMicSensitivity(sensitivity: number): void;
  setInputVolume(volume: number): void;
};

type MicTrack<P> = {
  getProcessor(): unknown;
  setProcessor(processor: P): Promise<void>;
  stopProcessor(): Promise<void>;
};

type Options<P extends AdjustableProcessor> = {
  room: Room;
  localParticipant: LocalParticipant;
  /** Settings changes are applied only once the initial connection sync is done. */
  isReady: () => boolean;
  mode: NoiseReductionMode;
  sensitivity: number;
  inputVolume: number;
  create: (kind: Exclude<ProcessorKind, "none">, sensitivity: number, inputVolume: number) => P;
  kindOf: (processor: P | null) => ProcessorKind;
  onFailure: (desired: ProcessorKind, err: unknown) => void;
};

export function useMicProcessor<P extends AdjustableProcessor>(options: Options<P>) {
  const { room, localParticipant, mode, sensitivity, inputVolume } = options;

  /** The live processor, for readers outside the effects (mic health). */
  const processorRef = useRef<P | null>(null);

  // Latest settings and callbacks, for event handlers registered once per room. Declared before the
  // effects below, so it is current by the time they run.
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  function micTrack(): MicTrack<P> | undefined {
    // The mic publication's track is a LocalAudioTrack, which carries the processor API.
    return localParticipant.getTrackPublication(Track.Source.Microphone)?.track as MicTrack<P> | undefined;
  }

  function liveProcessor(): P | null {
    // Only processors created through `create` are ever attached to the mic track.
    const live = (micTrack()?.getProcessor() as P | undefined) ?? null;
    processorRef.current = live;
    return live;
  }

  // Switch processor when the settings change.
  useEffect(() => {
    if (!latest.current.isReady()) return;
    const audioTrack = micTrack();
    if (!audioTrack) return;

    const { kindOf, create, onFailure } = latest.current;
    const desired = desiredProcessor(mode, sensitivity, inputVolume);
    const live = liveProcessor();

    if (desired === kindOf(live)) {
      if (live) {
        live.setMicSensitivity(sensitivity);
        live.setInputVolume(inputVolume);
      }
      return;
    }

    let cancelled = false;

    async function switchProcessor(track: MicTrack<P>) {
      if (track.getProcessor()) {
        await track.stopProcessor();
      }
      processorRef.current = null;
      if (cancelled || desired === "none") return;

      const processor = create(desired, sensitivity, inputVolume);
      processorRef.current = processor;
      try {
        await track.setProcessor(processor);
      } catch (err) {
        // init() failed, so nothing is attached to the track.
        processorRef.current = null;
        throw err;
      }
    }

    switchProcessor(audioTrack).catch((err) => {
      if (!cancelled) onFailure(desired, err);
    });

    return () => {
      cancelled = true;
    };
  }, [mode, sensitivity, inputVolume, localParticipant]);

  // Apply a processor to every mic track published: on join, and again for the new track a rejoin
  // publishes. The effect above won't catch this since the settings haven't changed.
  useEffect(() => {
    function handleLocalTrackPublished(pub: LocalTrackPublication) {
      if (pub.source !== Track.Source.Microphone) return;
      // A mic publication's track is a LocalAudioTrack.
      const audioTrack = pub.track as MicTrack<P> | undefined;
      if (!audioTrack) return;

      const { mode: m, sensitivity: s, inputVolume: v, create, onFailure } = latest.current;
      const desired = desiredProcessor(m, s, v);
      ensureProcessor<P>(audioTrack, desired, (kind) => create(kind, s, v))
        .then((attached) => {
          if (attached) processorRef.current = attached;
        })
        .catch((err) => {
          processorRef.current = null;
          onFailure(desired, err);
        });
    }

    // The disconnect stops the track and destroys its processor.
    function handleDisconnected() {
      processorRef.current = null;
    }

    room.on(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
    room.on(RoomEvent.Disconnected, handleDisconnected);
    return () => {
      room.off(RoomEvent.LocalTrackPublished, handleLocalTrackPublished);
      room.off(RoomEvent.Disconnected, handleDisconnected);
    };
  }, [room]);

  return {
    processorRef,
    currentKind: (): ProcessorKind => latest.current.kindOf(liveProcessor()),
  };
}
