import { useEffect, useRef, useState } from "react";
import i18n from "../i18n";
import { useCameraEffectStore } from "../stores/cameraEffectStore";
import { CameraFeed } from "./cameraFeed";
import { effectFailureText, recordEffectFailure, reportSlowEffect } from "./effectNotices";
import { CameraEffectError } from "./effectSession";

type PreviewState = { status: "loading" | "live" } | { status: "error"; message: string };

/** The user's own camera with the chosen effect, captured for this screen only and sent nowhere. */
export function useCameraPreview(enabled: boolean, deviceId: string) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const video = videoRef.current;
    const abort = new AbortController();
    let feed: CameraFeed | null = null;
    let failed = false;

    function fail(error: unknown) {
      feed?.stop();
      feed = null;
      if (abort.signal.aborted) return;
      failed = true;
      // The first place an effect is tried, so also where a broken build shows first.
      if (error instanceof CameraEffectError) recordEffectFailure(error, undefined);
      const message = error instanceof CameraEffectError
        ? effectFailureText(error.reason) : i18n.t("common:callCameraFailed");
      setState({ status: "error", message });
    }

    async function open() {
      failed = false;
      setState({ status: "loading" });
      try {
        feed = await CameraFeed.open({
          deviceId,
          signal: abort.signal,
          isWanted: () => !abort.signal.aborted,
          onEnded: () => fail(null),
          onEffectFailed: fail,
          onEffectSlow: (averageMs) => reportSlowEffect(averageMs, undefined),
        });
      } catch (error) {
        fail(error);
        return;
      }
      if (!feed) return;
      // Closed between the capture and this line.
      if (abort.signal.aborted) return feed.stop();
      if (video) feed.track.attach(video);
      setState({ status: "live" });
    }

    void open();
    // A live preview follows the choice by itself; a failed one starts over with it.
    const unsubscribe = useCameraEffectStore.subscribe((next, previous) => {
      if (failed && next.effect !== previous.effect) void open();
    });
    return () => {
      abort.abort();
      unsubscribe();
      if (video) feed?.track.detach(video);
      feed?.stop();
    };
  }, [enabled, deviceId, attempt]);

  return { videoRef, state, retry: () => setAttempt((n) => n + 1) };
}
