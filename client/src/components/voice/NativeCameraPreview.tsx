import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { effectFailureText } from "../../camera/effectNotices";
import { CameraEffectError } from "../../camera/effectSession";
import { syncNativeCameraEffect } from "../../camera/nativeCameraEffect";
import { reportMedia } from "../../errorReporting";
import { useNativeOverlayLayout, type OverlayBox, type OverlayLayout } from "../../hooks/useNativeOverlayLayout";
import { useCameraEffectStore } from "../../stores/cameraEffectStore";
import { NativeVoice } from "../../utils/nativePlugins";
import LoadingIndicator from "../shared/LoadingIndicator";
import CameraPreviewError from "./CameraPreviewError";

const publish = ({ clip, rects, holes }: OverlayLayout) => {
  void NativeVoice.setCameraPreviewLayout({ clip, shares: rects, holes, cornerRadius: 16 })
    .catch(() => reportMedia("video.layout.failed"));
};
const hide = () => {};

/** The app captures and draws the picture over this box; the page only says where it goes. */
export default function NativeCameraPreview() {
  const { t } = useTranslation("common");
  const [boxes, setBoxes] = useState<OverlayBox[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const register = useCallback((el: HTMLDivElement | null) => setBoxes(el ? [{ key: "preview", el }] : []), []);
  useNativeOverlayLayout({ active: !error, clipEl: boxes[0]?.el ?? null, boxes, publish, hide });

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let closed = false;
    let failed = false;
    function fail(reason: unknown) {
      if (closed) return;
      failed = true;
      setError(reason instanceof CameraEffectError ? effectFailureText(reason.reason) : t("callCameraFailed"));
      void NativeVoice.closeCameraPreview().catch(() => {});
    }
    syncNativeCameraEffect().then(() => closed ? undefined : NativeVoice.openCameraPreview()).catch(fail);
    const listener = NativeVoice.addListener("nativeCameraEffect", (event) => {
      if (event.kind === "failed") fail(new CameraEffectError("failed"));
      else if (event.kind === "previewFailed") fail(null);
    });
    // Another choice starts a failed preview over; a live one changes by itself.
    const unsubscribe = useCameraEffectStore.subscribe((next, previous) => {
      if (failed && next.effect !== previous.effect) retry();
    });
    return () => {
      closed = true;
      unsubscribe();
      void listener.then((handle) => handle.remove()).catch(() => {});
      void NativeVoice.closeCameraPreview().catch(() => {});
    };
  }, [attempt, retry, t]);

  return (
    <div className="camera-effects-preview" ref={register}>
      {error ? <CameraPreviewError message={error} onRetry={retry} /> : <LoadingIndicator />}
    </div>
  );
}
