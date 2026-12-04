/**
 * useMicProcessor — keeps the microphone track's audio processor (denoiser / gate) in step with the
 * settings, for every mic track the call publishes.
 *
 * Whether a track is processed is read from the track itself. LiveKit destroys the processor with
 * the track when the room disconnects, and the track a rejoin publishes starts without one; a
 * remembered "already applied" left it raw for the rest of the call.
 */
import { useEffect, useRef, useState } from "react";
import { RoomEvent, Track } from "livekit-client";
import type { LocalParticipant, LocalTrackPublication, Room } from "livekit-client";
import type { NoiseReductionMode } from "../stores/slices/voiceSettingsSlice";
import {
  desiredProcessor,
  reconcileProcessor,
  type AdjustableProcessor,
  type ProcessorKind,
} from "../audio/micProcessorChoice";

export type { AdjustableProcessor };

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

function micTrackOf<P>(participant: LocalParticipant): MicTrack<P> | undefined {
  // The mic publication's track is a LocalAudioTrack, which carries the processor API.
  return participant.getTrackPublication(Track.Source.Microphone)?.track as MicTrack<P> | undefined;
}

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

  // Brings the mic track in line with the latest settings. Runs one at a time, each reading the
  // settings when it starts: a change made while a processor is still starting waits for it, then
  // applies, instead of finding no processor yet and doing nothing.
  const [syncProcessor] = useState(() => {
    let tail: Promise<void> = Promise.resolve();
    async function run() {
      const { localParticipant: participant, mode: m, sensitivity: s, inputVolume: v, create, kindOf, onFailure } =
        latest.current;
      const track = micTrackOf<P>(participant);
      if (!track) return;
      const desired = desiredProcessor(m, s, v);
      try {
        const attached = await reconcileProcessor(track, desired, { sensitivity: s, inputVolume: v }, (kind) => create(kind, s, v), kindOf);
        // A disconnect meanwhile destroyed the track and what it carried.
        processorRef.current = micTrackOf(participant) === track ? attached : null;
      } catch (err) {
        // A failed init() leaves nothing new attached.
        processorRef.current = (track.getProcessor() as P | undefined) ?? null;
        onFailure(desired, err);
      }
    }
    return () => {
      tail = tail.then(run);
      return tail;
    };
  });

  // Switch processor when the settings change.
  useEffect(() => {
    if (!latest.current.isReady()) return;
    void syncProcessor();
  }, [mode, sensitivity, inputVolume, localParticipant, syncProcessor]);

  // Apply a processor to every mic track published: on join, and again for the new track a rejoin
  // publishes. The effect above won't catch this since the settings haven't changed.
  useEffect(() => {
    function handleLocalTrackPublished(pub: LocalTrackPublication) {
      if (pub.source !== Track.Source.Microphone) return;
      void syncProcessor();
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
  }, [room, syncProcessor]);

  function liveProcessor(): P | null {
    const live = (micTrackOf<P>(localParticipant)?.getProcessor() as P | undefined) ?? null;
    processorRef.current = live;
    return live;
  }

  return {
    processorRef,
    currentKind: (): ProcessorKind => latest.current.kindOf(liveProcessor()),
  };
}
