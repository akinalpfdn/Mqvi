/**
 * Feeds the development-only mic trace (audio/micTrace) from the call: the device list on every
 * change, each restart of the mic with the device it really opened, the raw capture's end and mute
 * events, the track LiveKit sends, and the processor's audio context. A no-op unless tracing.
 */
import { useEffect } from "react";
import { ParticipantEvent, RoomEvent, Track, TrackEvent } from "livekit-client";
import type { LocalParticipant, LocalTrack, Room } from "livekit-client";
import { MIC_TRACE_ENABLED, describeCapture, measureLevel, micTrace } from "../audio/micTrace";
import { rawCaptureTrack } from "../audio/rawCapture";

function describeMic(track: LocalTrack | undefined): Record<string, unknown> {
  if (!track) return { mic: null };
  const processor = track.getProcessor() as { name?: string; audioContext?: BaseAudioContext } | undefined;
  return {
    capture: describeCapture(rawCaptureTrack(track)),
    constraintsDeviceId: track.constraints.deviceId,
    isMuted: track.isMuted,
    processor: processor?.name ?? null,
    contextState: processor?.audioContext?.state ?? null,
    sentTrackId: track.sender?.track?.id ?? null,
    processedTrackId: processor ? track.mediaStreamTrack.id : null,
  };
}

export function useMicTrace(room: Room, localParticipant: LocalParticipant): void {
  useEffect(() => {
    if (!MIC_TRACE_ENABLED) return;

    const micTrack = () => localParticipant.getTrackPublication(Track.Source.Microphone)?.track;

    async function onDeviceChange() {
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      micTrace("devicechange", {
        inputs: devices.filter((d) => d.kind === "audioinput").map((d) => ({ id: d.deviceId, label: d.label, group: d.groupId })),
        outputs: devices.filter((d) => d.kind === "audiooutput").map((d) => ({ id: d.deviceId, label: d.label, group: d.groupId })),
        mic: describeMic(micTrack()),
      });
    }

    let watched: LocalTrack | undefined;
    let watchedCapture: MediaStreamTrack | undefined;
    let watchedContext: BaseAudioContext | undefined;
    const onCaptureEnded = () => micTrace("capture_ended", { mic: describeMic(watched) });
    const onCaptureMute = () => micTrace("capture_os_muted", { mic: describeMic(watched) });
    const onCaptureUnmute = () => micTrace("capture_os_unmuted", { mic: describeMic(watched) });
    const onContextState = () => micTrace("processor_context", { state: watchedContext?.state ?? null });
    const onRestarted = () => {
      micTrace("mic_restarted", { mic: describeMic(watched) });
      watchCapture();
    };
    const onEnded = () => micTrace("mic_ended", { mic: describeMic(watched) });
    const onMuted = () => micTrace("mic_muted", { mic: describeMic(watched) });
    const onUnmuted = () => micTrace("mic_unmuted", { mic: describeMic(watched) });

    function watchCapture() {
      watchedCapture?.removeEventListener("ended", onCaptureEnded);
      watchedCapture?.removeEventListener("mute", onCaptureMute);
      watchedCapture?.removeEventListener("unmute", onCaptureUnmute);
      watchedContext?.removeEventListener("statechange", onContextState);
      watchedCapture = watched ? rawCaptureTrack(watched) : undefined;
      watchedContext = (watched?.getProcessor() as { audioContext?: BaseAudioContext } | undefined)?.audioContext;
      watchedCapture?.addEventListener("ended", onCaptureEnded);
      watchedCapture?.addEventListener("mute", onCaptureMute);
      watchedCapture?.addEventListener("unmute", onCaptureUnmute);
      watchedContext?.addEventListener("statechange", onContextState);
    }

    function watchMic() {
      const track = micTrack();
      if (track === watched) return;
      watched?.off(TrackEvent.Restarted, onRestarted);
      watched?.off(TrackEvent.Ended, onEnded);
      watched?.off(TrackEvent.Muted, onMuted);
      watched?.off(TrackEvent.Unmuted, onUnmuted);
      watched = track;
      watched?.on(TrackEvent.Restarted, onRestarted);
      watched?.on(TrackEvent.Ended, onEnded);
      watched?.on(TrackEvent.Muted, onMuted);
      watched?.on(TrackEvent.Unmuted, onUnmuted);
      watchCapture();
      micTrace("mic_published", { mic: describeMic(watched) });
    }

    const onActiveDevice = (kind: MediaDeviceKind, deviceId: string) => micTrace("livekit_active_device", { kind, deviceId });
    const onDevicesError = (err: Error) => micTrace("livekit_devices_error", { name: err.name, message: err.message });

    // Levels of the raw capture and of what is sent: silence is invisible to every other field.
    const levelTimer = setInterval(() => {
      const track = watched;
      if (!track) return;
      const raw = rawCaptureTrack(track);
      const sent = track.sender?.track ?? undefined;
      void (async () => {
        const rawDb = raw && raw.readyState === "live" ? await measureLevel(raw, 300) : null;
        const sentDb = sent && sent.readyState === "live" ? await measureLevel(sent, 300) : null;
        micTrace("mic_level", { rawDb, sentDb, isMuted: track.isMuted, capture: (raw?.label ?? "").slice(0, 40) });
      })();
    }, 3_000);

    // Incoming audio, every second: samples the receiver had to make up (concealment) and samples the
    // playout had to make up (synthesized). A gap a mic reopen causes in what the user hears shows here.
    const lastInbound = new Map<string, Record<string, number>>();
    const inboundTimer = setInterval(() => {
      room.remoteParticipants.forEach((participant) => {
        participant.audioTrackPublications.forEach((publication) => {
          const receiver = publication.track?.receiver;
          if (!receiver) return;
          void receiver.getStats().then((report) => {
            const now: Record<string, number> = {};
            report.forEach((stat: Record<string, unknown>) => {
              if (stat.type === "inbound-rtp") {
                now.concealedSamples = Number(stat.concealedSamples ?? 0);
                now.concealmentEvents = Number(stat.concealmentEvents ?? 0);
                now.samplesReceived = Number(stat.totalSamplesReceived ?? 0);
              }
              if (stat.type === "media-playout") {
                now.synthesizedEvents = Number(stat.synthesizedSamplesEvents ?? 0);
                now.synthesizedMs = Math.round(Number(stat.synthesizedSamplesDuration ?? 0) * 1000);
              }
            });
            const key = `${participant.identity}:${publication.trackSid}`;
            const before = lastInbound.get(key);
            lastInbound.set(key, now);
            if (!before) return;
            const delta = Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - (before[k] ?? 0)]));
            micTrace("inbound_audio", { from: participant.identity, ...delta });
          });
        });
      });
    }, 1_000);

    watchMic();
    void onDeviceChange();
    localParticipant.on(ParticipantEvent.LocalTrackPublished, watchMic);
    room.on(RoomEvent.ActiveDeviceChanged, onActiveDevice);
    room.on(RoomEvent.MediaDevicesError, onDevicesError);
    navigator.mediaDevices?.addEventListener("devicechange", onDeviceChange);

    return () => {
      clearInterval(levelTimer);
      clearInterval(inboundTimer);
      watched?.off(TrackEvent.Restarted, onRestarted);
      watched?.off(TrackEvent.Ended, onEnded);
      watched?.off(TrackEvent.Muted, onMuted);
      watched?.off(TrackEvent.Unmuted, onUnmuted);
      watched = undefined;
      watchCapture();
      localParticipant.off(ParticipantEvent.LocalTrackPublished, watchMic);
      room.off(RoomEvent.ActiveDeviceChanged, onActiveDevice);
      room.off(RoomEvent.MediaDevicesError, onDevicesError);
      navigator.mediaDevices?.removeEventListener("devicechange", onDeviceChange);
    };
  }, [room, localParticipant]);
}
