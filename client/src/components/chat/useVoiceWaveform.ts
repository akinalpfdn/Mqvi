import { useEffect, useState, type RefObject } from "react";
import { summarizeVoice, validWaveform, voiceWaveforms, type VoiceWaveform } from "../../utils/voiceWaveform";

// Decode one visible clip at a time. Never decode a whole music library on chat open.
const MAX_BYTES = 8 * 1024 * 1024;
let queue = Promise.resolve();

async function analyze(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_BYTES) {
    await response.body?.cancel();
    return;
  }
  const bytes = await response.arrayBuffer();
  if (signal.aborted || !bytes.byteLength || bytes.byteLength > MAX_BYTES) return;
  // No speaker, microphone or live audio context needed for a low-resolution envelope.
  const decoder = new OfflineAudioContext(1, 1, 12000);
  const audio = await decoder.decodeAudioData(bytes);
  if (signal.aborted || audio.duration > 310) return;
  return summarizeVoice(audio.getChannelData(0), Math.round(audio.duration * 1000));
}

export function useVoiceWaveform(
  container: RefObject<HTMLDivElement | null>,
  owner: object,
  url: string | undefined,
  bytes: number | null,
  preview?: VoiceWaveform,
) {
  const [decoded, setDecoded] = useState<{ owner: object; waveform: VoiceWaveform }>();
  const waveform = validWaveform(preview) ? preview
    : decoded?.owner === owner ? decoded.waveform : voiceWaveforms.get(owner);

  useEffect(() => {
    const node = container.current;
    if (waveform || !node || !url || !bytes || bytes < 0 || bytes > MAX_BYTES || typeof OfflineAudioContext === "undefined") return;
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
        if (signal.aborted) return;
        // A stalled download must not monopolize the queue.
        const timeout = window.setTimeout(() => controller.abort(), 15000);
        try {
          const result = voiceWaveforms.get(owner) ?? await analyze(url, signal);
          if (!signal.aborted && result) {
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
  }, [container, owner, url, bytes, waveform]);

  return waveform;
}
