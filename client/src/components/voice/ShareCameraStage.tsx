import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cameraSlot, mediaStyle, mixedMediaLayout, shareSlot, ShareLayoutContext, type MediaSplit } from "./mixedMediaLayout";
import { useMediaDrag, type MediaDrop } from "./useMediaDrag";
import ScreenShareResizeHandle from "./ScreenShareResizeHandle";
import SplitLayoutButton from "./SplitLayoutButton";
import { useSplitDirection } from "./useSplitDirection";

type Props = {
  share: ReactNode;
  children: ReactNode;
  shareIds?: string[];
  cameraIds: string[];
  expanded: boolean;
  dragKey?: string;
  onSwap: (from: string, to: string) => void;
  onToggle?: () => void;
};

function slotOf(el: HTMLElement) {
  return el.dataset.cameraId ? cameraSlot(el.dataset.cameraId) : shareSlot(el.dataset.shareId!);
}

/** One layout, separate stable DOM parents for native camera and share clipping. */
export default function ShareCameraStage({ share, children, shareIds = [], cameraIds, expanded, dragKey, onSwap, onToggle }: Props) {
  const { t } = useTranslation("voice");
  const stage = useRef<HTMLDivElement>(null);
  const dividers = useRef<HTMLDivElement>(null);
  const shares = shareIds.map(shareSlot);
  const cameras = cameraIds.map(cameraSlot);
  const all = shares.length === 1 ? [...shares, ...cameras] : [...cameras, ...shares];
  const initial = expanded ? all : shares;
  const key = JSON.stringify(initial);
  const [split, setSplit] = useState<MediaSplit & { key: string }>({ key });
  if (split.key !== key) setSplit({ key });
  const direction = useSplitDirection(stage, shares.length > 0, split.direction);
  const vertical = direction === "vertical";
  const slots = split.slots ?? initial;
  const { areas, handles } = mixedMediaLayout(slots, direction, split);
  const tiled = handles.length > 0;

  const drop: MediaDrop = (from, to, zone) => {
    if ((!expanded || !shares.length) && from.dataset.cameraId && to.dataset.cameraId) {
      onSwap(from.dataset.cameraId, to.dataset.cameraId);
      return;
    }
    const source = slotOf(from);
    const target = slotOf(to);
    const reveal = !expanded && !!(from.dataset.cameraId || to.dataset.cameraId);
    const items = reveal ? all : slots;
    if (!items.includes(source) || !items.includes(target)) return;
    if (reveal) onToggle?.();
    const nextKey = JSON.stringify(reveal ? all : initial);
    if (zone === "center") {
      const swap = items.map((id) => id === source ? target : id === target ? source : id);
      setSplit({ ...(!reveal && split), key: nextKey, slots: swap });
      return;
    }
    // Edge drops give one panel an entire side. Center drops keep the existing dividers.
    setSplit({
      key: nextKey, direction: zone === "left" || zone === "right" ? "horizontal" : "vertical",
      reversed: zone === "right" || zone === "bottom", primary: items.length > 3,
      slots: [source, ...items.filter((slot) => slot !== source)],
    });
  };
  const drag = useMediaDrag(dragKey, shares.length ? "mixed" : "grid", drop);

  function resize(handle: typeof handles[number], delta: number) {
    const el = dividers.current;
    if (!el) return;
    const gap = parseFloat(getComputedStyle(el).getPropertyValue("--divider")) || 0;
    const extent = handle.direction === "vertical" ? el.clientHeight : el.clientWidth;
    const size = (extent + gap) * handle.span;
    if (!size) return;
    setSplit((prev) => {
      const ratio = (prev.ratios?.[handle.path] ?? 0.5) + delta / size;
      return { ...prev, direction, ratios: { ...prev.ratios, [handle.path]: Math.max(0.2, Math.min(0.8, ratio)) } };
    });
  }

  const label = t(expanded ? "expandShare" : "splitWithCamera");
  return (
    <div className="share-camera-stage" ref={stage} {...drag} data-split={tiled ? direction : undefined}>
      <ShareLayoutContext.Provider value={areas}>
        {share}
        {children}
      </ShareLayoutContext.Provider>
      {tiled && (
        <div className="media-dividers" ref={dividers}>
          {handles.map((handle) => (
            <ScreenShareResizeHandle key={handle.path} direction={handle.direction} style={mediaStyle(handle)}
              onResize={(delta) => resize(handle, delta)}
              onReset={() => setSplit({ ...split, ratios: { ...split.ratios, [handle.path]: 0.5 } })} />
          ))}
        </div>
      )}
      {(tiled || onToggle) && (
        <div className="camera-pair-controls">
          {split.primary && <button type="button" className="screen-share-toggle" title={t("restoreGrid")}
            aria-label={t("restoreGrid")} onClick={() => setSplit({ key, direction, slots })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <rect x="2" y="4" width="20" height="16" rx="2" /><path d="M12 4v16M2 12h20" />
            </svg>
          </button>}
          {tiled && <SplitLayoutButton vertical={vertical} onClick={() => setSplit({
            ...split, direction: vertical ? "horizontal" : "vertical", ratios: undefined,
          })} />}
          {onToggle && <button type="button" className="screen-share-toggle" aria-label={label} title={label} onClick={onToggle}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              {expanded ? <rect x="14" y="13" width="5" height="4" rx=".5" fill="currentColor" />
                : <path d={vertical ? "M2 12h20" : "M12 4v16"} />}
            </svg>
          </button>}
        </div>
      )}
    </div>
  );
}
