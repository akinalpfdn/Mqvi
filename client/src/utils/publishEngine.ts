/**
 * publishEngine.ts — which engine carries a screen share.
 *
 * Two modes, three engines. "Smooth Video" is always the native helper (hardware H264/H265).
 * "Sharp Video" is the browser's getDisplayMedia + VP9 — except on an HDR display, where Chromium
 * captures 8-bit and clips HDR content, so the helper takes it instead: the same tone-mapped
 * capture as smooth, fed to libwebrtc's software VP9 with the browser engine's own settings.
 */

import { VideoPreset } from "livekit-client";
import type { ScreenShareCaptureOptions, TrackPublishOptions } from "livekit-client";
import type { ScreenShareMode, ScreenShareQuality } from "../stores/slices/voiceSettingsSlice";

/** A helper engine, as the server's fallback report names it. */
export type NativeEngine = "smooth" | "sharp_hdr";
export type PublishEngine = NativeEngine | "browser";

/**
 * The helper's exit code when the source it was capturing went away — the window closed, the game
 * exited. The user's doing, like a browser share whose source closes, so it is not shown as an
 * error. Kept in step with `SOURCE_GONE_EXIT` in native/game-capture/src/main.rs.
 */
export const HELPER_EXIT_SOURCE_GONE = 3;

/**
 * Whether this desktop app ships the capture helper: Windows and macOS do, Linux and the browser do
 * not. Kept in step with `hasCaptureHelper` in electron/captureArgs.ts.
 */
export function hasCaptureHelper(platform: string | undefined): boolean {
  return platform === "win32" || platform === "darwin";
}

/** "Sharp Video"'s encoding. The browser publishes with it; the helper's sharp engine copies it. */
export function sharpShareEncoding(quality: ScreenShareQuality): { maxBitrate: number; maxFramerate: number } {
  return { maxBitrate: quality === "720p" ? 1_500_000 : 3_000_000, maxFramerate: 30 };
}

/**
 * How the browser engine publishes a share at this quality. Given per share, never as Room options:
 * LiveKit builds a new Room whenever its options change, which dropped the whole call mid-share.
 */
export function browserSharePublishOptions(quality: ScreenShareQuality): TrackPublishOptions {
  return {
    screenShareEncoding: sharpShareEncoding(quality),
    screenShareSimulcastLayers:
      quality === "720p"
        ? [new VideoPreset(1280, 720, 800_000, 15)]
        : [new VideoPreset(1280, 720, 1_500_000, 30), new VideoPreset(1280, 720, 800_000, 15)],
    videoCodec: "vp9",
  };
}

/** The capture size the browser engine asks for at this quality. */
export function browserShareResolution(quality: ScreenShareQuality): NonNullable<ScreenShareCaptureOptions["resolution"]> {
  return quality === "720p" ? { width: 1280, height: 720, frameRate: 30 } : { width: 1920, height: 1080, frameRate: 30 };
}

export function choosePublishEngine(opts: {
  mode: ScreenShareMode;
  /** From the encoder probe; null = could not tell, so smooth is still tried. */
  smoothSupported: boolean | null;
  /** From the HDR probe; null = could not tell, so the browser keeps sharp as before. */
  hdrActive: boolean | null;
  /** The helper exists only in the Windows and macOS desktop apps. */
  hasHelper: boolean;
}): PublishEngine {
  if (!opts.hasHelper) return "browser";
  if (opts.mode === "smooth" && opts.smoothSupported !== false) return "smooth";
  return opts.hdrActive === true ? "sharp_hdr" : "browser";
}

/**
 * `choosePublishEngine`, asking about HDR only when the answer can change the result: a smooth share
 * tone-maps on its own, so it never waits on the probe.
 */
export async function resolvePublishEngine(opts: {
  mode: ScreenShareMode;
  smoothSupported: boolean | null;
  hasHelper: boolean;
  askHdr: () => Promise<boolean | null>;
}): Promise<PublishEngine> {
  const { askHdr, ...rest } = opts;
  const withoutHdr = choosePublishEngine({ ...rest, hdrActive: null });
  if (withoutHdr !== "browser" || !rest.hasHelper) return withoutHdr;
  const hdrActive = await askHdr().catch(() => null);
  return choosePublishEngine({ ...rest, hdrActive });
}
