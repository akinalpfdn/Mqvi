import { mixedMediaLayout, moveSlot, ShareLayoutContext, type Slot } from "./mixedMediaLayout";
import { placeMedia, useMediaDrag, type MediaDrop } from "./useMediaDrag";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import ScreenShareResizeHandle from "./ScreenShareResizeHandle";
import SplitLayoutButton from "./SplitLayoutButton";
import { useSplitDirection, type SplitDirection } from "./useSplitDirection";

type Props = {
  share: ReactNode;
  children: ReactNode;
  shareIds?: string[];
  focused: string | null;
  dragKey?: string;
  onFocus: (id: string) => void;
  onSwap: (from: string, to: string) => void;
  onToggle?: () => void;
};

type Split = {
  key?: string;
  direction?: SplitDirection;
  reversed?: boolean;
  fraction?: number;
  stackFraction?: number;
  slots?: Slot[];
};

/** Share first, with an opt-in split for the selected camera. Keep both feeds mounted. */
export default function ShareCameraStage({ share, children, shareIds, focused, dragKey, onFocus, onSwap, onToggle }: Props) {
  const key = shareIds && focused ? JSON.stringify([shareIds, focused]) : undefined;
  const { t } = useTranslation("voice");
  const stage = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState<Split>({ key });
  if (split.key !== key) setSplit({ key });
  const direction = useSplitDirection(stage, !!shareIds, split.direction);
  const vertical = direction === "vertical";
  const label = t(key ? "expandShare" : "splitWithCamera");

  const multi = shareIds && shareIds.length > 1;
  const slots = split.slots ?? [null, ...(shareIds ?? [])];
  const layout = key && multi ? mixedMediaLayout(slots, direction, !!split.reversed) : undefined;

  const drop: MediaDrop = (from, to, zone) => {
    if (from.dataset.cameraId && to.dataset.cameraId) {
      onSwap(from.dataset.cameraId, to.dataset.cameraId);
      return;
    }
    const id = from.dataset.cameraId ?? to.dataset.cameraId ?? focused;
    if (!shareIds || !id) return;
    if (id !== focused) onFocus(id);
    const placement = placeMedia(zone, multi || !!from.dataset.shareId, split.reversed);
    const rotate = placement.direction && placement.direction !== direction;
    setSplit({
      key: JSON.stringify([shareIds, id]),
      direction: placement.direction ?? direction,
      reversed: multi && zone === "center" ? split.reversed : zone === "center" && !key ? false : placement.reversed,
      fraction: rotate ? undefined : split.fraction,
      stackFraction: rotate ? undefined : split.stackFraction,
      slots: multi ? moveSlot(slots, from.dataset.shareId ?? null, to.dataset.shareId ?? null, zone) : undefined,
    });
  };
  const drag = useMediaDrag(dragKey, shareIds ? "mixed" : "grid", drop);

  function resize(delta: number, stack = false) {
    const el = stage.current;
    if (!el) return;
    const extent = vertical !== stack ? "offsetHeight" : "offsetWidth";
    let total: number;
    if (layout) {
      const css = getComputedStyle(el);
      total = el[extent] - 2 * parseFloat(css.paddingTop) - parseFloat(css.getPropertyValue("--divider"));
    } else {
      const screen = el.querySelector<HTMLElement>(":scope > .screen-share-view");
      const camera = el.querySelector<HTMLElement>(":scope > .voice-camera-focus");
      if (!screen || !camera) return;
      total = screen[extent] + camera[extent];
    }
    if (!(total > 0)) return;
    const field = stack ? "stackFraction" : "fraction";
    setSplit((prev) => ({
      ...prev, direction, [field]: Math.max(0.2, Math.min(0.8, (prev[field] ?? 0.5) + delta / total)),
    }));
  }

  const style: CSSProperties & { "--media-first"?: number; "--stack-first"?: number } = {
    ...layout?.style, "--media-first": split.fraction, "--stack-first": split.stackFraction,
  };
  const otherDirection = vertical ? "horizontal" : "vertical";
  return (
    <div className="share-camera-stage" ref={stage} {...drag} data-split={key ? direction : undefined}
      data-multi={layout ? "" : undefined} data-reversed={key && split.reversed || undefined} style={style}>
      <ShareLayoutContext.Provider value={{ areas: layout?.areas, onCameraDrop: shareIds ? drop : undefined }}>
        {share}
      </ShareLayoutContext.Provider>
      {key && <ScreenShareResizeHandle direction={direction} onResize={resize}
        onReset={() => setSplit({ ...split, fraction: undefined })} />}
      {layout && slots.length === 3 && <ScreenShareResizeHandle direction={otherDirection}
        onResize={(delta) => resize(delta, true)} onReset={() => setSplit({ ...split, stackFraction: undefined })} />}
      {children}
      {onToggle && (
        <div className="camera-pair-controls">
          {key && <SplitLayoutButton vertical={vertical} onClick={() => setSplit({
            ...split, direction: otherDirection, fraction: undefined, stackFraction: undefined,
          })} />}
          <button type="button" className="screen-share-toggle" aria-label={label} title={label} onClick={onToggle}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              {key ? <rect x="14" y="13" width="5" height="4" rx=".5" fill="currentColor" />
                : <path d={vertical ? "M2 12h20" : "M12 4v16"} />}
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
