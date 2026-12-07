/**
 * Development-only trace of the microphone's life, for bugs that depend on the OS, the browser or a
 * device and must be measured rather than inferred: device lists, every getUserMedia and what it
 * returned, capture restarts, the noise processor, LiveKit's own track and device logs.
 *
 * On only when the dev server was started with MIC_TRACE_FILE (vite.config.ts): lines are posted to
 * it and appended to that file. In a build, and in dev without it, every call is a no-op.
 */
import { LogLevel, setLogExtension, setLogLevel } from "livekit-client";

// Absent under vitest, which does not read vite.config.ts's `define`.
export const MIC_TRACE_ENABLED = typeof __MIC_TRACE__ !== "undefined" && __MIC_TRACE__;
const ENABLED = MIC_TRACE_ENABLED;
const FLUSH_MS = 250;

let pending: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let installed = false;

function safeJson(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function flush(): void {
  flushTimer = null;
  if (pending.length === 0) return;
  const body = pending.join("\n");
  pending = [];
  void fetch("/__mic-trace", { method: "POST", body, keepalive: true }).catch(() => {});
}

export function micTrace(event: string, data: Record<string, unknown> = {}): void {
  if (!ENABLED) return;
  pending.push(JSON.stringify({ t: new Date().toISOString(), event, ...(safeJson(data) as object) }));
  if (flushTimer === null) flushTimer = setTimeout(flush, FLUSH_MS);
}

/** What a capture track is: the device it really opened and its state. */
export function describeCapture(track: MediaStreamTrack | undefined): Record<string, unknown> {
  if (!track || typeof track.getSettings !== "function") return { track: null };
  const s = track.getSettings();
  return {
    id: track.id,
    label: track.label,
    deviceId: s.deviceId,
    groupId: s.groupId,
    sampleRate: s.sampleRate,
    channelCount: s.channelCount,
    echoCancellation: s.echoCancellation,
    noiseSuppression: s.noiseSuppression,
    autoGainControl: s.autoGainControl,
    voiceIsolation: (s as { voiceIsolation?: boolean }).voiceIsolation,
    readyState: track.readyState,
    muted: track.muted,
    enabled: track.enabled,
  };
}

/** Wraps getUserMedia and LiveKit's logger once. */
export function installMicTrace(): void {
  if (!ENABLED || installed || !navigator.mediaDevices) return;
  installed = true;
  micTrace("trace_started", { pageLoadedAt: new Date(performance.timeOrigin).toISOString() });

  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  let call = 0;
  navigator.mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
    const id = ++call;
    micTrace("gum_call", { id, constraints });
    try {
      const stream = await original(constraints);
      micTrace("gum_result", { id, audio: stream.getAudioTracks().map(describeCapture) });
      return stream;
    } catch (err) {
      micTrace("gum_error", { id, name: (err as Error)?.name, message: (err as Error)?.message });
      throw err;
    }
  };

  // The startup probe (ideal vs exact) answered its question on 2026-12-05 and opened a Bluetooth
  // mic dozens of times; it runs only when asked for.
  if (import.meta.env.VITE_MIC_TRACE_PROBE === "1") setTimeout(() => void runDeviceProbe(original), 1_500);

  setLogLevel(LogLevel.debug);
  setLogExtension((level, msg, context) => {
    if (!/track|device|processor|restart|mute|ended|publish|sender/i.test(msg)) return;
    micTrace("livekit", { level, msg, context });
  });
}

/** The processing LiveKit asks for with a call's mic (its audio capture defaults plus ours). */
const CALL_PROCESSING: MediaTrackConstraints = {
  autoGainControl: true,
  echoCancellation: true,
  noiseSuppression: true,
  voiceIsolation: true,
  channelCount: 1,
} as MediaTrackConstraints;

// One context for every measurement, opening no output device: an output stream on a Bluetooth
// headset changes the very thing being measured.
let levelContext: AudioContext | null = null;

/** Peak level of a track over ms, in dBFS; "silent" for all-zero samples, "error" when unreadable. */
export async function measureLevel(track: MediaStreamTrack, ms = 400): Promise<number | "silent" | "error"> {
  let source: MediaStreamAudioSourceNode | undefined;
  try {
    levelContext ??= new AudioContext({ sinkId: { type: "none" } } as AudioContextOptions);
    const ctx = levelContext;
    if (ctx.state !== "running") await ctx.resume();
    source = ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    const until = performance.now() + ms;
    while (performance.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      peak = Math.max(peak, Math.sqrt(sum / buf.length));
    }
    return peak > 0 ? Math.max(-120, Math.round(20 * Math.log10(peak))) : "silent";
  } catch {
    return "error";
  } finally {
    source?.disconnect();
  }
}

/**
 * For each mic: ideal vs exact deviceId, with and without the call's processing, with and without
 * a default capture already open. Records the device each request really got and its level.
 */
async function runDeviceProbe(gum: (c: MediaStreamConstraints) => Promise<MediaStream>): Promise<void> {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  const mics = devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
  if (mics.length === 0 || mics.some((d) => !d.label)) {
    micTrace("probe_skipped", { reason: "no mic permission or no mics", count: mics.length });
    return;
  }
  const osDefault = devices.find((d) => d.kind === "audioinput" && d.deviceId === "default");
  micTrace("probe_start", {
    mics: mics.map((d) => ({ id: d.deviceId, label: d.label, group: d.groupId })),
    osDefault: osDefault ? { label: osDefault.label, group: osDefault.groupId } : null,
  });
  for (const mic of mics) {
    for (const processing of [true, false]) {
      for (const exact of [false, true]) {
        for (const defaultOpen of [false, true]) {
          let held: MediaStream | undefined;
          let got: MediaStream | undefined;
          const ask = { mic: mic.label, processing, exact, defaultOpen };
          try {
            if (defaultOpen) held = await gum({ audio: { deviceId: { exact: "default" } } });
            const deviceId = exact ? { exact: mic.deviceId } : mic.deviceId;
            got = await gum({ audio: { deviceId, ...(processing ? CALL_PROCESSING : {}) } });
            const track = got.getAudioTracks()[0];
            const settings = track.getSettings();
            micTrace("probe_result", {
              ...ask,
              gotLabel: track.label,
              gotDeviceId: settings.deviceId,
              gotGroup: settings.groupId,
              wantedGroup: mic.groupId,
              gotRightDevice: settings.groupId === mic.groupId,
              levelDb: await measureLevel(track),
            });
          } catch (err) {
            micTrace("probe_result", { ...ask, error: `${(err as Error)?.name}: ${(err as Error)?.message}` });
          } finally {
            got?.getTracks().forEach((t) => t.stop());
            held?.getTracks().forEach((t) => t.stop());
          }
        }
      }
    }
  }
  micTrace("probe_done");
}

