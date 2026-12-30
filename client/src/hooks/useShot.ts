import { useCallback, useEffect, useRef } from "react";
import { useShotCameraStore, type ShotRequest } from "../stores/shotCameraStore";

/** Opens the app's own camera. When the asking component goes away, the screen closes and still answers with what was taken. */
export function useShot() {
  const asked = useRef<ShotRequest | null>(null);
  useEffect(() => () => {
    if (asked.current) useShotCameraStore.getState().withdraw(asked.current);
  }, []);
  return useCallback((request: ShotRequest) => {
    asked.current = request;
    return useShotCameraStore.getState().open(request);
  }, []);
}
