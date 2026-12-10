/**
 * Drives the stream focus store from whether a screen share is being watched. Desktop only: on a
 * phone both side panels are drawers that are already shut.
 */
import { useEffect } from "react";
import { useIsWatchingShare } from "./useIsWatchingShare";
import { useStreamFocusStore } from "../stores/streamFocusStore";

export function useStreamFocus(enabled: boolean): void {
  const isWatchingShare = useIsWatchingShare();
  const active = enabled && isWatchingShare;

  useEffect(() => {
    if (!active) return;
    useStreamFocusStore.getState().enter();
    return () => useStreamFocusStore.getState().exit();
  }, [active]);
}
