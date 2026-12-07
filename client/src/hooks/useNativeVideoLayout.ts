/** Keeps the native video views on the call screen's boxes, with holes where the page draws over them. */

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { PluginListenerHandle } from "@capacitor/core";

import { NativeP2PCall } from "../native/nativeP2PCall";
import { useNativeOverlayLayout, type OverlayLayout } from "./useNativeOverlayLayout";

export { coverings, type Rect } from "./useNativeOverlayLayout";

/** Matches the PiP's border radius in globals.css, so the native corner follows the CSS one. */
const PIP_CORNER_RADIUS = 8;

export function useNativeVideoLayout(options: {
  active: boolean;
  /** The call area the feeds are confined to — the box the page clips them against. */
  clipEl: HTMLElement | null;
  remoteEl: HTMLElement | null;
  localEl: HTMLElement | null;
  mirrorLocal: boolean;
}): void {
  const { clipEl, remoteEl, localEl, mirrorLocal } = options;
  // Native engines also run audio-only calls; no feeds means no observers or layout work.
  const active = options.active && !!(remoteEl || localEl);

  // Last shape reported for each feed, kept so a swap can re-apply it: the picture-in-picture
  // box changes which feed it holds, and the native side only reports a shape when it changes.
  const shapes = useRef<{ remote: string | null; local: string | null }>({ remote: null, local: null });

  // Boxes for native feeds take their aspect ratio from the feed; an empty <video> defaults to 2:1.
  useEffect(() => {
    if (!active) return;

    const apply = () => {
      for (const [element, aspect] of [
        [remoteEl, shapes.current.remote],
        [localEl, shapes.current.local],
      ] as const) {
        if (!element) continue;
        if (aspect) element.style.setProperty("--pip-aspect", aspect);
        else element.style.removeProperty("--pip-aspect");
      }
    };
    apply();

    let handle: PluginListenerHandle | null = null;
    let cancelled = false;
    const record = (source: "remote" | "local", width: number, height: number) => {
      shapes.current[source] = `${width} / ${height}`;
      apply();
    };
    void NativeP2PCall.addListener("videoSize", (data) => record(data.source, data.width, data.height))
      .then(async (listener) => {
        if (cancelled) {
          void listener.remove();
          return;
        }
        handle = listener;
        // Sizes reported before this subscribed; events are not retained.
        const sizes = await NativeP2PCall.getVideoSizes();
        if (cancelled) return;
        if (sizes.remote) record("remote", sizes.remote.width, sizes.remote.height);
        if (sizes.local) record("local", sizes.local.width, sizes.local.height);
      })
      .catch((err) => console.error("[p2p] native videoSize listener failed:", err));

    return () => {
      cancelled = true;
      void handle?.remove();
    };
  }, [active, remoteEl, localEl]);

  const boxes = useMemo(() => [{ key: "remote", el: remoteEl }, { key: "local", el: localEl }], [remoteEl, localEl]);
  const publish = useCallback(
    ({ clip, rects, holes }: OverlayLayout) => {
      void NativeP2PCall.setVideoLayout({
        clip,
        remote: rects.remote ?? null,
        local: rects.local ?? null,
        holes,
        cornerRadius: PIP_CORNER_RADIUS,
        mirrorLocal,
      }).catch((err) => console.error("[p2p] native setVideoLayout failed:", err));
    },
    [mirrorLocal]
  );
  const hide = useCallback(() => {
    void NativeP2PCall.hideVideo().catch(() => {});
  }, []);

  useNativeOverlayLayout({ active, clipEl, boxes, publish, hide });
}
