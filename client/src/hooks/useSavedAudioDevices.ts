/**
 * Puts the call on this machine's saved speaker and microphone, and back on them when they are
 * plugged in after the call started. A saved device that is not plugged in is never handed to
 * LiveKit (see savedDeviceStatus); the user is told once, and only about a device this machine has
 * had: an id from another machine is never coming.
 */

import { useEffect, useRef } from "react";
import { RoomEvent, ConnectionState, ParticipantEvent, Track, TrackEvent } from "livekit-client";
import type { AudioCaptureOptions, LocalAudioTrack, LocalParticipant, LocalTrack, Room } from "livekit-client";
import { capturesDevice, listsMic, savedDeviceStatus } from "../utils/savedAudioDevice";
import { failedMic, setFailedMic, setMicrophoneEnabled } from "../audio/setMicrophoneEnabled";
import { rawCaptureTrack } from "../audio/rawCapture";
import { useToastStore } from "../stores/toastStore";
import { useAudioDeviceStore } from "../stores/audioDeviceStore";
import { micTrace } from "../audio/micTrace";
import i18n from "../i18n";

/** How often LiveKit's fall back to the default is undone in a window, before the mic is left there. */
const MIC_PUT_BACK_MAX = 3;
const MIC_PUT_BACK_WINDOW_MS = 30_000;

/** Device ids that stand for "whatever the OS uses": LiveKit and the OS move them by themselves. */
function followsOS(deviceId: string): boolean {
  return deviceId === "default" || deviceId === "communications";
}

/** The call's audio processing, as LiveKit opened the mic with it (its defaults merged with ours). */
function callProcessing(room: Room): AudioCaptureOptions {
  const processing: AudioCaptureOptions = { ...room.options.audioCaptureDefaults };
  delete processing.deviceId;
  return processing;
}

/** The device id a constraint names, exact or not. */
function unwrapDeviceId(constraint: ConstrainDOMString | undefined): string | undefined {
  if (typeof constraint === "string") return constraint;
  if (Array.isArray(constraint)) return constraint[0];
  const value = constraint?.exact ?? constraint?.ideal;
  return Array.isArray(value) ? value[0] : value;
}

export function useSavedAudioDevices(room: Room, localParticipant: LocalParticipant, inputDevice: string, outputDevice: string, wantsOpenMic?: () => boolean): void {
  // The call has just opened the mic: device names are readable, and listing them now is part of
  // connecting. Pickers opened during the call then list nothing. Joined muted without having granted
  // the mic before, the names only become readable when the mic is first published.
  useEffect(() => {
    function listWhenConnected() {
      if (room.state === ConnectionState.Connected) void useAudioDeviceStore.getState().refresh();
    }
    function listWhenNamesMissing() {
      const { devices, refresh } = useAudioDeviceStore.getState();
      if (devices.length === 0 || devices.some((d) => !d.label)) void refresh();
    }
    listWhenConnected();
    room.on(RoomEvent.Connected, listWhenConnected);
    localParticipant.on(ParticipantEvent.LocalTrackPublished, listWhenNamesMissing);
    return () => {
      room.off(RoomEvent.Connected, listWhenConnected);
      localParticipant.off(ParticipantEvent.LocalTrackPublished, listWhenNamesMissing);
    };
  }, [room, localParticipant]);

  // switchActiveDevice stores the speaker on the Room, so tracks that arrive later play on it too.
  // LiveKit moves off a speaker that is unplugged by itself, and never onto one plugged in later.
  useEffect(() => {
    // LiveKit resolves "default" to today's physical speaker. An empty sink follows OS changes.
    const target = outputDevice === "default" ? "" : outputDevice;
    let cancelled = false;
    let toldMissing = false;

    async function applyOutputDevice() {
      const status = !target || followsOS(target)
        ? ("present" as const)
        : await savedDeviceStatus("audiooutput", target).catch(() => "unknown" as const);
      if (cancelled) return;
      if (status === "missing" || status === "foreign") {
        if (status === "missing" && !toldMissing) {
          toldMissing = true;
          useToastStore.getState().addToast("warning", i18n.t("voice:outputDeviceMissing"), 8_000);
        }
        return;
      }
      toldMissing = false;
      try {
        await room.switchActiveDevice("audiooutput", target);
      } catch (err) {
        console.error("[useSavedAudioDevices] Failed to switch output device:", err);
      }
    }

    function applyWhenConnected() {
      if (room.state === ConnectionState.Connected) void applyOutputDevice();
    }

    applyWhenConnected();
    room.on(RoomEvent.Connected, applyWhenConnected);
    room.on(RoomEvent.Reconnected, applyWhenConnected);
    // LiveKit can switch away from an empty sink during its asynchronous device scan.
    if (!target) room.on(RoomEvent.MediaDevicesChanged, applyWhenConnected);
    else navigator.mediaDevices?.addEventListener("devicechange", applyWhenConnected);

    return () => {
      cancelled = true;
      room.off(RoomEvent.Connected, applyWhenConnected);
      room.off(RoomEvent.Reconnected, applyWhenConnected);
      room.off(RoomEvent.MediaDevicesChanged, applyWhenConnected);
      navigator.mediaDevices?.removeEventListener("devicechange", applyWhenConnected);
    };
  }, [room, outputDevice]);

  const previousInput = useRef(inputDevice);
  // LiveKit leaves a call on the mic it began with, even on "Default" when the OS default changes.
  // The mic is asked for exactly where the browser lists it (see listsMic), and a mic that is gone is
  // moved to the default first, so an exact request never names a device that is not there. A muted
  // mic takes the device when it is next unmuted. With no mic published yet (joined muted, push-to-talk
  // not pressed) the switch still updates the Room's capture defaults, which the first unmute reads.
  useEffect(() => {
    // "Default" is stored as "": it must still move the call off a mic chosen before it.
    const target = inputDevice || "default";
    const selected = previousInput.current !== inputDevice;
    previousInput.current = inputDevice;
    let cancelled = false;
    let appliedAlias: { device: MediaDeviceInfo; capture: MediaStreamTrack } | undefined;

    /** Returns whether it restarted the mic (or re-aimed a muted one). */
    async function applyInputDevice(recover = false): Promise<boolean> {
      if (cancelled || failedMic(room) === target || room.state !== ConnectionState.Connected) return false;
      let wanted = target;
      micTrace("input_apply", { target });
      // Listed once per check, for all three questions below.
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
      const listed = () => Promise.resolve(devices);
      if (!followsOS(wanted)) {
        const status = await savedDeviceStatus("audioinput", wanted, listed).catch(() => "unknown" as const);
        micTrace("input_status", { target, status, cancelled });
        if (cancelled || status === "foreign" || status === "unknown") return false;
        // Unplugged: the mic must not stay asked for exactly that device, or an unmute cannot open it.
        if (status === "missing") wanted = "default";
      }
      const exact = listsMic(devices, wanted);
      const alias = followsOS(wanted) ? devices.find((d) => d.kind === "audioinput" && d.deviceId === wanted) : undefined;
      const track = localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;
      if (track) {
        const capture = rawCaptureTrack(track);
        const onWanted = await capturesDevice(capture?.getSettings() ?? {}, wanted, listed);
        const asked = unwrapDeviceId(track.constraints.deviceId);
        micTrace("input_check", { wanted, onWanted, asked });
        // An exact OS default can still report a different group. Don't let our own
        // Restarted event or identical device lists repeatedly stop that live capture.
        if (asked === wanted && capture?.readyState === "live" && appliedAlias?.capture === capture &&
            alias?.deviceId === appliedAlias.device.deviceId && alias.groupId === appliedAlias.device.groupId &&
            alias.label === appliedAlias.device.label) return false;
        appliedAlias = undefined;
        if (onWanted && asked === wanted && capture?.readyState !== "ended") return false;
      }
      // The first capture may have fallen back during enumeration.
      if (cancelled || failedMic(room) === target || room.state !== ConnectionState.Connected) return false;
      try {
        // Exact: asked as a preference, Chrome opened the OS default every time, whichever mic was
        // chosen (measured on macOS/Electron, 2026-12-05). A muted mic takes it on its next unmute.
        micTrace("input_switch", { wanted, exact, hasTrack: !!track });
        const switched = await room.switchActiveDevice("audioinput", wanted, exact);
        if (switched && exact && alias && track && !track.isMuted) {
          const capture = rawCaptureTrack(track);
          if (capture?.readyState === "live") appliedAlias = { device: alias, capture };
        }
        micTrace("input_switched", { wanted });
      } catch (err) {
        micTrace("input_switch_error", { wanted, name: (err as Error)?.name, message: (err as Error)?.message });
        console.error("[useSavedAudioDevices] Failed to switch input device:", err);
        if (!cancelled) setFailedMic(room, target);
        if (track) await reopenStoppedMic(track);
        return false;
      }
      // With no publication the SDK only updates capture defaults. Reuse
      // the serialized opener, including when a first capture is pending.
      if (recover && !track && !cancelled && !localParticipant.isMicrophoneEnabled && room.state === ConnectionState.Connected && wantsOpenMic?.() &&
          !localParticipant.getTrackPublication(Track.Source.Microphone)) {
        await setMicrophoneEnabled(room, localParticipant, true);
      }
      return true;
    }

    /**
     * LiveKit stops the old capture before it asks for the new one: a restart that fails leaves an
     * unmuted mic stopped, published and silent. It is reopened on the default. A muted one is
     * reopened by LiveKit itself on unmute.
     */
    async function reopenStoppedMic(track: LocalAudioTrack): Promise<void> {
      if (cancelled || track.isMuted || rawCaptureTrack(track)?.readyState !== "ended") return;
      try {
        await track.restartTrack({ ...callProcessing(room), deviceId: "default" });
        aimNextMic("default");
        micTrace("input_reopened_on_default", {});
      } catch (err) {
        console.error("[useSavedAudioDevices] Failed to reopen the mic on the default:", err);
      }
    }

    /** A mic restarted directly: a mic published later (unmute after a server mute) opens the same device. */
    function aimNextMic(deviceId: ConstrainDOMString): void {
      if (room.options.audioCaptureDefaults) room.options.audioCaptureDefaults.deviceId = deviceId;
    }

    // One at a time: plugging a headset in fires devicechange several times, and each check must see
    // the mic the previous one left, or the mic restarts once per event.
    let applying = Promise.resolve();
    function queueInput(recover: boolean) {
      if (room.state !== ConnectionState.Connected) return;
      applying = applying.then(() => {
        if (!cancelled && recover) setFailedMic(room);
        return applyInputDevice(recover);
      }).then(() => undefined, (err: unknown) => {
        console.error("[useSavedAudioDevices] Failed to apply the input device:", err);
      });
    }

    const applyWhenConnected = () => queueInput(false);
    const deviceChanged = () => queueInput(true);

    // A mic whose capture ends is reopened by LiveKit on the default device, whatever was chosen: on
    // macOS a Bluetooth headset connecting, or leaving its mic mode, ends the built-in mic's capture.
    // Each restart is checked, and the chosen mic put back — at most a few times, should it keep ending.
    // LiveKit (2.26+) keeps the mic's processing on that reopen (setDeviceId keeps the constraints).
    const putBack: number[] = [];
    function onMicRestarted() {
      if (room.state !== ConnectionState.Connected) return;
      applying = applying
        .then(async () => {
          const now = Date.now();
          while (putBack.length > 0 && now - putBack[0] > MIC_PUT_BACK_WINDOW_MS) putBack.shift();
          micTrace("input_put_back_check", { recent: putBack.length });
          // The chosen mic keeps ending: it is left on the default.
          if (putBack.length >= MIC_PUT_BACK_MAX) return;
          if (await applyInputDevice()) putBack.push(now);
        })
        .then(() => undefined, (err: unknown) => {
          console.error("[useSavedAudioDevices] Failed to put the chosen mic back:", err);
        });
    }
    let watched: LocalTrack | undefined;
    function watchMic() {
      const track = localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
      if (track === watched) return;
      watched?.off(TrackEvent.Restarted, onMicRestarted);
      watched = track;
      watched?.on(TrackEvent.Restarted, onMicRestarted);
    }

    function checkPublication() {
      const previous = watched;
      watchMic();
      if (watched && watched !== previous) onMicRestarted();
    }

    watchMic();
    queueInput(selected);
    room.on(RoomEvent.Connected, applyWhenConnected);
    room.on(RoomEvent.Reconnected, applyWhenConnected);
    localParticipant.on(ParticipantEvent.LocalTrackPublished, checkPublication);
    navigator.mediaDevices?.addEventListener("devicechange", deviceChanged);

    return () => {
      cancelled = true;
      watched?.off(TrackEvent.Restarted, onMicRestarted);
      room.off(RoomEvent.Connected, applyWhenConnected);
      room.off(RoomEvent.Reconnected, applyWhenConnected);
      localParticipant.off(ParticipantEvent.LocalTrackPublished, checkPublication);
      navigator.mediaDevices?.removeEventListener("devicechange", deviceChanged);
    };
  }, [room, localParticipant, inputDevice, wantsOpenMic]);
}
