/**
 * Voice actions for components deep in the layout (the voice room's control bar) that the sidebar
 * gets as props. One value for both, built in AppLayout, so the two can never act differently.
 */

import { createContext, useContext } from "react";

export type VoiceActions = {
  toggleMute: () => void;
  toggleDeafen: () => void;
  toggleScreenShare: () => void;
  leaveVoice: () => void;
};

export const VoiceActionsContext = createContext<VoiceActions | null>(null);

export function useVoiceActions(): VoiceActions {
  const value = useContext(VoiceActionsContext);
  if (!value) {
    throw new Error("useVoiceActions must be used within VoiceActionsProvider");
  }
  return value;
}
