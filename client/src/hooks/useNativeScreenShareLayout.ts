/** Keeps the native voice room's screen-share views on the page's boxes (useNativeOverlayLayout). */

import { reportMedia } from "../errorReporting";
import { useCallback, useMemo } from "react";
import { nativeVoiceHideScreenShares, nativeVoiceSetScreenShareLayout } from "../utils/nativePlugins";
import { useNativeOverlayLayout, type OverlayLayout } from "./useNativeOverlayLayout";

export function useNativeScreenShareLayout(options: {
  active: boolean;
  clipEl: HTMLElement | null;
  /** By user id. A watched share without a box here is not drawn. */
  boxes: Record<string, HTMLElement>;
  cornerRadius: number;
}): void {
  const { active, clipEl, boxes, cornerRadius } = options;
  const list = useMemo(() => Object.entries(boxes).map(([key, el]) => ({ key, el })), [boxes]);
  const publish = useCallback(
    ({ clip, rects, holes }: OverlayLayout) => {
      void nativeVoiceSetScreenShareLayout({ clip, shares: rects, holes, cornerRadius }).catch(() =>
        reportMedia("screen_share.layout.failed")
      );
    },
    [cornerRadius]
  );
  const hide = useCallback(() => {
    void nativeVoiceHideScreenShares().catch(() => {});
  }, []);
  useNativeOverlayLayout({ active, clipEl, boxes: list, publish, hide });
}
