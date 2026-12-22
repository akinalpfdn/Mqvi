/**
 * The voice controls render in two places with two looks: the sidebar user bar (flat icons) and
 * the voice room's bar (the round DM-call buttons). Behaviour is shared; only these classes differ.
 */

export type VoiceControlVariant = "userBar" | "room";

/** Desktop uses the main button's context menu. Phones have a separate more menu. */
export type MediaOptions = "arrow" | "context" | "none";

type VoiceControlClasses = {
  group: string;
  button: string;
  chevron: string;
  end: string;
  /** A muted mic or deafened headset. */
  off: string;
  /** A running share or an open soundboard. */
  on: string;
};

export const VOICE_CONTROL_CLASSES: Record<VoiceControlVariant, VoiceControlClasses> = {
  userBar: {
    group: "ub-ctrl-group",
    button: "ub-ctrl",
    chevron: "ub-chevron",
    end: "ub-ctrl ub-end",
    off: "active",
    on: "active",
  },
  room: {
    group: "vcb-group",
    button: "p2p-ctrl-btn",
    chevron: "vcb-chevron",
    end: "p2p-ctrl-btn end-call",
    off: "active",
    on: "vcb-on",
  },
};

/** "base" plus "state" when the condition holds. */
export function controlClass(base: string, state: string, when: boolean): string {
  return when ? `${base} ${state}` : base;
}
