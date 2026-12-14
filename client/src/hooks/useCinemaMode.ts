/**
 * Cinema mode — the stream fills the screen, the phone turns sideways and the status bar steps aside.
 *
 * Not the Fullscreen API: in a WebView there is no browser chrome to hide, so its only benefit
 * is gone, and it cannot be entered without a user gesture. A fixed, full-viewport element does
 * the same job with none of the rules. The rotation is the part that actually needs native
 * help — see utils/orientation.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useBackHandler } from "./useBackHandler";
import { enterLandscape, restoreOrientation } from "../utils/orientation";
import { hideStatusBar, showStatusBar } from "../utils/systemBars";

export function useCinemaMode(ref: RefObject<HTMLElement | null>) {
  const [isCinema, setIsCinema] = useState(false);
  // Read by the unmount cleanup, which must not restore an orientation it never changed.
  const isCinemaRef = useRef(false);

  const enter = useCallback(() => {
    setIsCinema(true);
    isCinemaRef.current = true;
    void enterLandscape(ref.current);
    void hideStatusBar();
  }, [ref]);

  const exit = useCallback(() => {
    setIsCinema(false);
    isCinemaRef.current = false;
    void restoreOrientation();
    void showStatusBar();
  }, []);

  // Native back already dispatches through the shared stack. A second Capacitor
  // listener would also minimize the call behind the stream on the same press.
  useBackHandler(exit, isCinema);

  // The call ends, the stream stops, the panel goes away — and the phone must not be left
  // sideways looking at a portrait app.
  useEffect(
    () => () => {
      if (!isCinemaRef.current) return;
      void restoreOrientation();
      void showStatusBar();
    },
    []
  );

  return { isCinema, enter, exit };
}
