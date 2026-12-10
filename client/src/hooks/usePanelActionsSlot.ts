/**
 * The place at the right end of a panel's tab row where the active view puts its header buttons
 * (pins, search, call…). The view keeps the state; only the buttons move there (PanelHeaderActions).
 */
import { createContext, useContext } from "react";

export const PanelActionsSlotContext = createContext<HTMLElement | null>(null);

export function usePanelActionsSlot(): HTMLElement | null {
  return useContext(PanelActionsSlotContext);
}
