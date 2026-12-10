/**
 * Drives the stream focus store from whether a screen share is being watched with the voice room on
 * screen. Desktop only: on a phone both side panels are drawers that are already shut.
 *
 * On screen, not merely watched: a share keeps being watched while the user goes to a text channel,
 * and the panels stayed shut there. Every panel is visible on a desktop, so the room is on screen
 * when it is the shown tab of any of them.
 */
import { useEffect } from "react";
import { useIsWatchingShare } from "./useIsWatchingShare";
import { useStreamFocusStore } from "../stores/streamFocusStore";
import { useUIStore } from "../stores/uiStore";

export function useStreamFocus(enabled: boolean): void {
  const isWatchingShare = useIsWatchingShare();
  const isRoomOnScreen = useUIStore((s) =>
    Object.values(s.panels).some((panel) => {
      const shown = panel.tabs.find((tab) => tab.id === panel.activeTabId);
      return shown?.type === "voice" || shown?.type === "screen";
    })
  );
  const active = enabled && isWatchingShare && isRoomOnScreen;

  useEffect(() => {
    if (!active) return;
    useStreamFocusStore.getState().enter();
    return () => useStreamFocusStore.getState().exit();
  }, [active]);
}
