/**
 * VoiceActionsProvider — hands the layout's voice actions to the voice room (see useVoiceActions).
 */

import type { ReactNode } from "react";
import { VoiceActionsContext, type VoiceActions } from "../../hooks/useVoiceActions";

function VoiceActionsProvider({ value, children }: { value: VoiceActions; children: ReactNode }) {
  return <VoiceActionsContext.Provider value={value}>{children}</VoiceActionsContext.Provider>;
}

export default VoiceActionsProvider;
