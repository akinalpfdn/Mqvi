import { placeMedia, useMediaDrag } from "./useMediaDrag";
import { useSplitDirection } from "./useSplitDirection";
import { useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PrivateViewContext } from "./privateView";
import { useTranslation } from "react-i18next";
import ScreenShareResizeHandle from "./ScreenShareResizeHandle";
import SplitLayoutButton from "./SplitLayoutButton";

type Props = {
  count: number;
  cameraPair?: string;
  focused?: string | null;
  watching: boolean;
  children: ReactNode;
};

type Split = {
  pair?: string;
  direction?: "horizontal" | "vertical";
  reversed?: boolean;
  fraction?: number;
};

/** Keep the same video nodes through focus, sharing and local layout changes. */
export default function ParticipantStage({ count, cameraPair, focused, watching, children }: Props) {
  const { t } = useTranslation("voice");
  const grid = useRef<HTMLDivElement>(null);
  const privateView = useContext(PrivateViewContext);
  const [split, setSplit] = useState<Split>({ pair: cameraPair });
  if (split.pair !== cameraPair) setSplit({ pair: cameraPair });

  const pairVisible = !!cameraPair && !focused && !watching;
  const direction = useSplitDirection(grid, pairVisible, split.direction);
  const vertical = direction === "vertical";
  const drag = useMediaDrag(pairVisible ? cameraPair : undefined, "pair", (from, to, zone) => {
    const first = !!(from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
    const placement = placeMedia(zone, first, split.reversed);
    setSplit({ ...split, ...placement, fraction: placement.direction && placement.direction !== direction
      ? undefined : split.fraction });
  });

  useLayoutEffect(() => {
    if (focused && grid.current) grid.current.scrollTop = 0;
  }, [focused]);

  function resize(delta: number) {
    // Mixed orientations can start far from 50/50. Pick up the actual divider position.
    const tiles = grid.current?.querySelectorAll<HTMLElement>(":scope > .voice-participant");
    if (tiles?.length !== 2) return;
    const extent = vertical ? "offsetHeight" : "offsetWidth";
    const total = tiles[0][extent] + tiles[1][extent];
    if (!total) return;
    const first = tiles[split.reversed ? 1 : 0][extent] / total;
    setSplit((prev) => ({
      ...prev, direction,
      fraction: Math.max(0.2, Math.min(0.8, (prev.fraction ?? first) + delta / total)),
    }));
  }

  const className = focused ? "voice-camera-focus" : watching ? "voice-grid-strip"
    : count > 8 ? "voice-room-grid crowded" : "voice-room-grid";
  const style: CSSProperties & { "--camera-first"?: number } = {
    "--camera-first": pairVisible ? split.fraction : undefined,
  };

  return (
    <div ref={grid} {...drag} className={className} data-count={!focused && !watching && !privateView ? count : undefined}
      data-private={privateView?.preview ? true : undefined}
      data-split={pairVisible ? direction : undefined} data-reversed={pairVisible && split.reversed || undefined}
      data-resized={pairVisible && split.fraction !== undefined || undefined} style={style}>
      {children}
      {pairVisible && (
        <>
          <ScreenShareResizeHandle direction={direction} onResize={resize}
            onReset={() => setSplit({ pair: cameraPair })} />
          <div className="camera-pair-controls">
            <button type="button" className="screen-share-toggle" title={t("swapCameras")}
              aria-label={t("swapCameras")} onClick={() => setSplit({ ...split, reversed: !split.reversed })}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 8h18l-5-5M21 16H3l5 5" transform={vertical ? "rotate(90 12 12)" : undefined} />
              </svg>
            </button>
            <SplitLayoutButton vertical={vertical} onClick={() => setSplit({
              ...split, direction: vertical ? "horizontal" : "vertical", fraction: undefined,
            })} />
          </div>
        </>
      )}
    </div>
  );
}
