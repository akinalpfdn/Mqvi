import { useEffect, useState, type RefObject } from "react";
import { summarizeVoice, validWaveform, voiceWaveforms, type VoiceWaveform } from "../../utils/voiceWaveform";

// Decode one visible clip at a time. Never decode a whole music library on chat open.
const MAX_BYTES = 8 * 1024 * 1024;
// MediaRecorder WebM clips can lack a finite duration even after metadata loads.
const UNKNOWN_DURATION_BYTES = 1024 * 1024;
const MAX_SECONDS = 310;
const unsupported = new WeakSet<object>();
let queue = Promise.resolve();

async function analyze(url: string, signal: AbortSignal, limit: number) {
  const response = await fetch(url, { signal });
  if (!response.ok || Number(response.headers.get("Content-Length")) > limit) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (signal.aborted || size > limit) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  if (signal.aborted || !size) return;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // No speaker, microphone or live audio context needed for a low-resolution envelope.
  const decoder = new OfflineAudioContext(1, 1, 12000);
  let audio: AudioBuffer;
  try {
    audio = await decoder.decodeAudioData(bytes.buffer);
  } catch (error) {
    // Only cache permanent failures from the decoder, never HTTP or stream errors.
    if (error instanceof DOMException && ["EncodingError", "NotSupportedError"].includes(error.name)) return null;
    throw error;
  }
  if (signal.aborted) return;
  if (audio.duration > MAX_SECONDS) return null;
  return summarizeVoice(audio.getChannelData(0), Math.round(audio.duration * 1000));
}

export function useVoiceWaveform(
  container: RefObject<HTMLDivElement | null>,
  owner: object,
  url: string | undefined,
  bytes: number | null,
  duration: number | undefined,
  preview?: VoiceWaveform,
) {
  const [decoded, setDecoded] = useState<{ owner: object; waveform: VoiceWaveform }>();
  const waveform = validWaveform(preview) ? preview
    : decoded?.owner === owner ? decoded.waveform : voiceWaveforms.get(owner);

  // Wait for the existing player's metadata before downloading a second copy.
  const limit = duration === undefined || duration > MAX_SECONDS ? 0
    : duration > 0 ? MAX_BYTES : UNKNOWN_DURATION_BYTES;

  useEffect(() => {
    const node = container.current;
    if (waveform || !node || !url || !bytes || bytes < 0 || bytes > limit || typeof OfflineAudioContext === "undefined") return;
    let disposed = false;
    let active: AbortController | undefined;
    function hide() {
      active?.abort();
      active = undefined;
    }
    const show = () => {
      if (active || disposed) return;
      const controller = new AbortController();
      active = controller;
      const { signal } = controller;
      queue = queue.then(async () => {
        if (signal.aborted || unsupported.has(owner)) return;
        // A stalled download must not monopolize the queue.
        const timeout = window.setTimeout(() => controller.abort(), 15000);
        try {
          const result = voiceWaveforms.get(owner) ?? await analyze(url, signal, limit);
          if (signal.aborted) return;
          if (result === null) unsupported.add(owner);
          else if (result) {
            voiceWaveforms.set(owner, result);
            setDecoded({ owner, waveform: result });
          }
        } finally {
          window.clearTimeout(timeout);
        }
      }).catch(() => {
        // Unsupported codecs and unavailable previews must not block native playback.
      });
    };
    if (typeof IntersectionObserver === "undefined") {
      show();
      return hide;
    }
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting ? show() : hide());
    observer.observe(node);
    return () => {
      disposed = true;
      observer.disconnect();
      hide();
    };
  }, [container, owner, url, bytes, limit, waveform]);

  return waveform;
}
