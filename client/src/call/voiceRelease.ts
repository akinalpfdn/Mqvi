import { nativeVoiceReleased } from "../utils/nativePlugins";

/** Longest a call waits for channel voice to let go of the mic and the audio session. */
export const VOICE_RELEASE_WAIT_MS = 3_000;

/**
 * Starting a call leaves the voice channel, and native voice (the mobile apps) lets go of the mic
 * and the audio session late. A call opens its own mic after that — but no longer than
 * VOICE_RELEASE_WAIT_MS, so a disconnect that never settles cannot keep the call from starting.
 */
export function waitForVoiceRelease(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, VOICE_RELEASE_WAIT_MS);
    void nativeVoiceReleased().then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
