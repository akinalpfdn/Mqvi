/**
 * PanelHeaderActions — renders a view's header buttons into its panel's tab row.
 */

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePanelActionsSlot } from "../../hooks/usePanelActionsSlot";

function PanelHeaderActions({ children }: { children: ReactNode }) {
  const slot = usePanelActionsSlot();
  // The slot is the tab row's own element; until it has mounted there is nowhere to put them.
  if (!slot) return null;
  return createPortal(children, slot);
}

export default PanelHeaderActions;
