import { reportMedia } from "../errorReporting";
import { useCallback, useState } from "react";
import { isCapacitor } from "../utils/constants";
import { NativeVoice } from "../utils/nativePlugins";
import { useNativeOverlayLayout, type OverlayLayout } from "./useNativeOverlayLayout";

const hide = () => {
  if (isCapacitor()) void NativeVoice.hideCameras().catch(() => {});
};

export function useNativeCameraLayout(front?: boolean) {
  const [boxes, setBoxes] = useState<{ key: string; el: HTMLElement }[]>([]);
  const register = useCallback((key: string, el: HTMLElement | null) => {
    setBoxes((previous) => {
      const next = previous.filter((box) => box.key !== key);
      if (el) next.push({ key, el });
      return next;
    });
  }, []);
  const clipEl = boxes[0]?.el.closest<HTMLElement>(".voice-room-grid, .voice-grid-strip, .voice-camera-focus") ?? null;
  const publish = useCallback(({ clip, rects, holes }: OverlayLayout) => {
    if (front === undefined) return;
    void NativeVoice.setCameraLayout({ clip, shares: rects, holes, cornerRadius: 16 }).catch(() => reportMedia("video.layout.failed"));
  }, [front]);
  useNativeOverlayLayout({ active: !!clipEl, clipEl, boxes, publish, hide });
  return register;
}
