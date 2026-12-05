// Tab-scoped flag for F5/reload voice recovery. Set when user joins voice,
// cleared on explicit leave. sessionStorage is tab-local — new tabs/windows
// start empty, which is what we want: only the SAME tab that was in voice
// should auto-recover after F5. A fresh tab must never claim voice on its own.
export const VOICE_RECOVERY_KEY = "mqvi_voice_recovery_channel";

type RecoveryMark = { channelId: string; joinId: string | null };

/** joinId names the call, so a reload recovers this call and not one another device took since. */
export function markVoiceActive(channelId: string, joinId: string): void {
  try {
    sessionStorage.setItem(VOICE_RECOVERY_KEY, JSON.stringify({ channelId, joinId }));
  } catch {
    /* ignore */
  }
}

/** A mark written before join ids is the bare channel id. */
function readMark(): RecoveryMark | null {
  const raw = sessionStorage.getItem(VOICE_RECOVERY_KEY);
  if (!raw) return null;
  try {
    const mark = JSON.parse(raw) as Partial<RecoveryMark>;
    if (typeof mark.channelId === "string") {
      return { channelId: mark.channelId, joinId: typeof mark.joinId === "string" && mark.joinId ? mark.joinId : null };
    }
  } catch {
    /* the bare channel id */
  }
  return { channelId: raw, joinId: null };
}

export function clearVoiceRecoveryMark(): void {
  try {
    sessionStorage.removeItem(VOICE_RECOVERY_KEY);
  } catch {
    /* ignore */
  }
}

export function isVoiceRecoveryAllowed(channelId: string): boolean {
  try {
    return readMark()?.channelId === channelId;
  } catch {
    return false;
  }
}

/** The join id of the call this tab was in, if its mark names one. */
export function voiceRecoveryJoinId(): string | null {
  try {
    return readMark()?.joinId ?? null;
  } catch {
    return null;
  }
}
