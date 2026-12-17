import { reportMedia } from "../errorReporting";
import { getCapacitorPlatform } from "./constants";

export interface SoundboardPlayer {
  volume: number;
  stop(): void;
}

// The call owns the audio session. On iOS use a gain-controlled PCM source for
// the signed WAV instead of relying on WKWebView's media-element volume.
export function playClip(url: string, volume: number, ended: () => void, scope?: "dm" | "channel"): SoundboardPlayer {
  let audio: HTMLAudioElement | undefined;
  let context: AudioContext | undefined;
  let gain: GainNode | undefined;
  const controller = new AbortController();
  const { signal } = controller;
  const deadline = setTimeout(() => {
    reportMedia("soundboard.playback.timeout", { scope });
    finish();
  }, 12_000);

  function closeContext() {
    void context?.close().catch(() => {});
    context = undefined;
    gain = undefined;
  }

  function stop() {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(deadline);
    closeContext();
    if (audio) {
      audio.pause();
      audio.src = "";
    }
  }

  function finish() {
    if (signal.aborted) return;
    stop();
    ended();
  }

  async function play() {
    if (getCapacitorPlatform() === "ios" && typeof AudioContext !== "undefined") {
      let stage: "context" | "download" | "decode" = "context";
      let code: number | undefined;
      try {
        const ctx = new AudioContext();
        context = ctx;
        // A WebKit resume can remain pending until a gesture. Start loading
        // immediately and fall back if the context still cannot play the clip.
        if (ctx.state !== "running") void ctx.resume().catch(() => {});
        stage = "download";
        const response = await fetch(url, { signal, credentials: "omit" });
        if (!response.ok) {
          code = response.status;
          throw new Error("Clip unavailable");
        }
        const data = await response.arrayBuffer();
        stage = "decode";
        const buffer = await ctx.decodeAudioData(data);
        stage = "context";
        if (signal.aborted) return;
        if (ctx.state !== "running") throw new Error("Audio context unavailable");
        gain = ctx.createGain();
        gain.gain.value = volume;
        gain.connect(ctx.destination);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(gain);
        source.onended = finish;
        source.start();
        return;
      } catch {
        if (signal.aborted) return;
        reportMedia(`soundboard.${stage}.failed`, { scope, code });
        closeContext();
        console.warn("[soundboard] PCM playback failed, trying media playback");
      }
    }
    audio = new Audio(url);
    audio.volume = volume;
    audio.muted = volume === 0;
    audio.addEventListener("ended", finish);
    audio.addEventListener("error", () => {
      if (signal.aborted) return;
      const code = audio?.error?.code;
      reportMedia(code === 2 ? "soundboard.download.failed" : code === 3 ? "soundboard.decode.failed"
        : "soundboard.playback.failed", { scope, code });
      finish();
    });
    await audio.play();
  }

  void play().catch((error: unknown) => {
    if (signal.aborted) return;
    reportMedia(error instanceof DOMException && error.name === "NotAllowedError"
      ? "soundboard.playback.blocked" : "soundboard.playback.failed", { scope });
    console.warn("[soundboard] Playback failed");
    finish();
  });
  return {
    stop,
    get volume() { return volume; },
    set volume(value) {
      volume = value;
      if (gain) gain.gain.value = value;
      if (audio) {
        audio.muted = value === 0;
        audio.volume = value;
      }
    },
  };
}
