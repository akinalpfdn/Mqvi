/** Only a coarse amplitude envelope belongs in an encrypted message, never PCM. */
export type VoiceWaveform = { durationMs: number; peaks: number[] };
const BARS = 40;
const LIVE_BARS = 24;

// Scope cached analysis to the original File, attachment or decrypted metadata object.
export const voiceWaveforms = new WeakMap<object, VoiceWaveform>();

export function validWaveform(value?: VoiceWaveform): value is VoiceWaveform {
  return !!value && Number.isInteger(value.durationMs) && value.durationMs > 0 && value.durationMs <= 310_000
    && Array.isArray(value.peaks) && value.peaks.length === BARS
    && value.peaks.every((n) => Number.isInteger(n) && n >= 0 && n <= 100);
}

function rms(data: Float32Array, start = 0, end = data.length) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

/** Reduce either sampled mic levels or decoded audio to the same number of bars. */
export function summarizeVoice(samples: Float32Array, durationMs: number): VoiceWaveform {
  const bars = Array.from({ length: BARS }, (_, i) => {
    const start = Math.floor(i * samples.length / BARS);
    const end = Math.max(start + 1, Math.floor((i + 1) * samples.length / BARS));
    return samples.length ? rms(samples, start, end) : 0;
  });
  const peak = Math.max(.02, ...bars);
  return { durationMs, peaks: bars.map((n) => Math.round(100 * Math.sqrt(n / peak))) };
}

/** The analyser borrows the recorder's stream. It never routes the mic to speakers. */
export function createVoiceMeter(stream: MediaStream) {
  if (typeof AudioContext === "undefined") return null;
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return null;
  }
  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 4096;
    source.connect(analyser);
    if (context.state === "suspended") void context.resume().catch(() => {});
    const frame = new Float32Array(analyser.fftSize);
    const levels: number[] = [];
    const history = Array<number>(LIVE_BARS).fill(0);
    return {
      sample() {
        if (context.state !== "running") return;
        analyser.getFloatTimeDomainData(frame);
        const level = rms(frame);
        levels.push(level);
        history.shift();
        history.push(Math.round(100 * Math.sqrt(Math.min(1, level * 4))));
        return history.slice();
      },
      save(file: File, durationMs: number) {
        if (!levels.length) return;
        const summary = summarizeVoice(Float32Array.from(levels), durationMs);
        if (validWaveform(summary)) voiceWaveforms.set(file, summary);
      },
      close() {
        source.disconnect();
        analyser.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    // Recording still works on platforms without a usable Web Audio input.
    void context.close().catch(() => {});
    return null;
  }
}
