/** StickerCutter — the user picks what part of a still picture becomes the sticker, and sees it before it is added. */

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  cutBounds, cutPath, drawCut, evenBox, firstBox, isEven, isLargeEnough, moveBox, pinchBox, resizeBox,
  type Box, type BoxShape, type Cut, type Handle, type Point, type Size,
} from "../../utils/stickerCut";
import { fitWithin } from "../../utils/imageEncoding";
import type { StickerLibrary } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import ShapeMenu from "./ShapeMenu";
import { useSubjectCut } from "./useSubjectCut";
import "./stickers.css";

const SHAPES = [
  { shape: "whole", label: "stickerCutWhole", icon: "M4 6h16v12H4zM4 15l4-4 4 4 3-3 5 5" },
  { shape: "square", label: "stickerCutSquare", icon: "M5 5h14v14H5z" },
  { shape: "rectangle", label: "stickerCutRectangle", icon: "M3 7h18v10H3z" },
  { shape: "circle", label: "stickerCutCircle", icon: "M4 12a8 8 0 1 1 16 0a8 8 0 1 1-16 0" },
  { shape: "ellipse", label: "stickerCutEllipse", icon: "M2 12a10 6 0 1 1 20 0a10 6 0 1 1-20 0" },
  { shape: "freehand", label: "stickerCutFreehand", icon: "M7 19c-5-2-4-7-1-8s0-6 5-7 5 4 8 4 4 6 1 8-8 5-13 3z" },
] as const;
/** Offered only where the phone's system can do it. */
const AUTO = { shape: "auto", label: "stickerCutAuto", icon: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16v4M17 18h4" } as const;
const AUTO_FAILED = { none: "stickerCutAutoNone", downloading: "stickerCutAutoDownloading", slow: "stickerCutAutoFailed", failed: "stickerCutAutoFailed" } as const;

/** Too little room for every shape beside the result. The same as in stickers.css. */
const NARROW = "(max-width: 520px), (max-height: 560px)";

const CORNERS: Handle[] = ["nw", "ne", "se", "sw"];
const SIDES: Handle[] = ["n", "e", "s", "w"];
const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
/** Steps of a drawn line, and of the arrow keys, as a part of the picture's longer side. */
const LINE_STEP = 0.004;
const KEY_STEP = 0.02;
/** The smallest box the handles leave, as a part of the picture's shorter side. */
const LEAST_BOX = 0.08;
/** Longer side of the shown result, twice its size on screen. */
const PREVIEW_EDGE = 224;

type Grab = { at: Point; box: Box; handle: Handle | null };
/** Two fingers: how far apart they were, and the middle between them. */
type Pinch = { distance: number; middle: Point; box: Box };

type StickerCutterProps = {
  /** Address of the picture, and its size when upright. */
  url: string;
  size: Size;
  limits: StickerLibrary["limits"];
  onCancel: () => void;
  onCut: (cut: Cut) => void;
};

function StickerCutter({ url, size, limits, onCancel, onCut }: StickerCutterProps) {
  const { t } = useTranslation("chat");
  const [shape, setShape] = useState<Cut["shape"]>("whole");
  const [box, setBox] = useState(() => firstBox(size));
  /** Every finished outline, the last one shown: undo goes back one. */
  const [outlines, setOutlines] = useState<Point[][]>([]);
  const [line, setLine] = useState<Point[] | null>(null);
  /** The picture at a size that is quick to draw while a handle is dragged. */
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const grab = useRef<Grab | null>(null);
  const fingers = useRef(new Map<number, Point>());
  const pinch = useRef<Pinch | null>(null);
  const isNarrow = useMediaQuery(NARROW);
  const auto = useSubjectCut(url, size, shape === "auto");

  const longer = Math.max(size.width, size.height);
  const least = Math.min(size.width, size.height, Math.max(limits.min_edge, Math.min(size.width, size.height) * LEAST_BOX));
  const cut: Cut = shape === "whole" ? { shape }
    : shape === "auto" ? (auto.subject ? { shape, ...auto.subject } : { shape: "freehand", points: [] })
    : shape === "freehand" ? { shape, points: line ?? outlines[outlines.length - 1] ?? [] }
    : { shape, box };
  const isDrawn = shape === "auto" ? !!auto.subject : shape !== "freehand" || outlines.length > 0;
  const isUsable = isDrawn && !line && isLargeEnough(cut, size, limits);

  function handleShape(next: Cut["shape"]) {
    if ((next === "square" || next === "circle")) setBox(evenBox(box));
    setShape(next);
  }

  function pointAt(e: React.PointerEvent): Point {
    const area = stage.current?.getBoundingClientRect();
    if (!area?.width || !area.height) return { x: 0, y: 0 };
    const within = (part: number, whole: number) => Math.max(0, Math.min(part, 1)) * whole;
    return { x: within((e.clientX - area.left) / area.width, size.width), y: within((e.clientY - area.top) / area.height, size.height) };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || shape === "whole" || shape === "auto") return;
    const at = pointAt(e);
    if (e.isPrimary) fingers.current.clear();
    fingers.current.set(e.pointerId, at);
    if (fingers.current.size === 2) {
      // A second finger is no part of the line, or of the pull, the first one began.
      setLine(null);
      grab.current = null;
      pinch.current = shape === "freehand" ? null : { ...spread(), box };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    if (!e.isPrimary) return;
    if (shape === "freehand") {
      setLine([at]);
    } else {
      const target = e.target as HTMLElement;
      if (!target.closest(".sticker-cut-box")) return;
      grab.current = { at, box, handle: (target.dataset.handle as Handle | undefined) ?? null };
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function spread() {
    const [a, b] = Array.from(fingers.current.values());
    return { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  function handlePointerMove(e: React.PointerEvent) {
    const at = pointAt(e);
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, at);
    if (fingers.current.size > 1) {
      const from = pinch.current;
      if (!from || shape === "whole" || shape === "freehand" || shape === "auto") return;
      const now = spread();
      const by = { x: now.middle.x - from.middle.x, y: now.middle.y - from.middle.y };
      setBox(pinchBox(from.box, now.distance / from.distance, by, size, isEven(shape), least));
      return;
    }
    if (line) {
      const last = line[line.length - 1];
      if (Math.hypot(at.x - last.x, at.y - last.y) >= longer * LINE_STEP) setLine([...line, at]);
      return;
    }
    const held = grab.current;
    if (!held || shape === "whole" || shape === "freehand" || shape === "auto") return;
    const by = { x: at.x - held.at.x, y: at.y - held.at.y };
    setBox(held.handle ? resizeBox(held.box, held.handle, by, size, isEven(shape), least) : moveBox(held.box, by, size));
  }

  function handlePointerEnd(e: React.PointerEvent) {
    fingers.current.delete(e.pointerId);
    pinch.current = null;
    grab.current = null;
    if (!line) return;
    setLine(null);
    // A tap or a line the system took away leaves the outline before it.
    const drawn: Cut = { shape: "freehand", points: line };
    if (e.type === "pointerup" && line.length > 2 && isLargeEnough(drawn, size, limits)) setOutlines([...outlines, line]);
  }

  function handleKeyDown(e: React.KeyboardEvent, boxShape: BoxShape) {
    const arrow = ARROWS[e.key];
    if (!arrow) return;
    e.preventDefault();
    const by = { x: arrow.x * longer * KEY_STEP, y: arrow.y * longer * KEY_STEP };
    if (!e.shiftKey) return setBox(moveBox(box, by, size));
    // Both ways at once would cancel out in a box with equal sides.
    const even = isEven(boxShape);
    const pull = even ? { x: by.x + by.y, y: by.x + by.y } : by;
    setBox(resizeBox(box, "se", pull, size, even, least));
  }

  const shapes = [...SHAPES, ...(auto.isOffered ? [AUTO] : [])];
  const path = cutPath(cut, size);
  const hint = shape === "auto" && !auto.subject ? (auto.failure ? AUTO_FAILED[auto.failure] : "stickerCutAutoWorking")
    : isDrawn && !line && !isUsable ? "stickerCutThin"
    : shape === "auto" ? "stickerCutAutoHint"
    : shape === "whole" ? "stickerCutWholeHint"
    : shape === "freehand" ? "stickerCutFreehandHint" : "stickerCutBoxHint";
  const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

  return createPortal(
    <div className="modal-backdrop modal-backdrop-confirm">
      <div className="modal-card modal-card-framed sticker-cutter" role="dialog" aria-modal="true" aria-label={t("stickerCut")}>
        <div className="modal-header">
          <h2 className="modal-title">{t("stickerCut")}</h2>
          <button type="button" className="toast-close" aria-label={t("common:close")} onClick={onCancel}>✕</button>
        </div>

        <div className="modal-body">
          <div className="sticker-cut-area">
            <div ref={stage} className="sticker-cut-stage" data-shape={shape}
              style={{ "--cut-ratio": size.width / size.height } as CSSProperties}
              onPointerDown={handlePointerDown} onPointerMove={handlePointerMove}
              onPointerUp={handlePointerEnd} onPointerCancel={handlePointerEnd}>
              <img src={url} alt="" draggable={false} onLoad={(e) => setSource(smallCopy(e.currentTarget, size))} />
              {auto.subject && shape === "auto" && <img className="sticker-cut-subject" src={auto.subject.picture.src} alt="" draggable={false} />}
              {shape === "auto" && !auto.subject && !auto.failure && <span className="sticker-cut-busy"><LoadingIndicator decorative /></span>}
              {shape !== "whole" && shape !== "auto" && (
                <svg viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
                  {path && !line && <path className="sticker-cut-outside" fillRule="evenodd" d={`M0 0h${size.width}v${size.height}h${-size.width}Z${path}`} />}
                  {path && <path className="sticker-cut-line" d={path} />}
                </svg>
              )}
              {(cut.shape !== "whole" && cut.shape !== "freehand" && cut.shape !== "auto") && (
                <div className="sticker-cut-box" tabIndex={0} role="group" aria-label={t("stickerCutBoxLabel")}
                  onKeyDown={(e) => handleKeyDown(e, cut.shape)}
                  style={{ left: percent(box.x, size.width), top: percent(box.y, size.height),
                    width: percent(box.width, size.width), height: percent(box.height, size.height) }}>
                  {[...CORNERS, ...(isEven(cut.shape) ? [] : SIDES)].map((handle) => <span key={handle} data-handle={handle} />)}
                </div>
              )}
            </div>
          </div>

          <div className="sticker-cut-choices">
            {isNarrow ? (
              <ShapeMenu label={t("stickerCutShapes")} value={shape} onChange={handleShape}
                options={shapes.map((option) => ({ value: option.shape, label: t(option.label), icon: option.icon }))} />
            ) : (
              <div className="sticker-cut-shapes" role="group" aria-label={t("stickerCutShapes")}>
                {shapes.map((option) => (
                  <button type="button" key={option.shape} aria-pressed={shape === option.shape} onClick={() => handleShape(option.shape)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d={option.icon} /></svg>
                    {t(option.label)}
                  </button>
                ))}
              </div>
            )}
            <CutPreview source={source} cut={cut} size={size} isShown={isUsable} />
          </div>

          <p className="sticker-cut-hint" role="status">{t(hint)}</p>
          <div className="modal-actions">
            {shape === "auto" && auto.failure && auto.failure !== "downloading" && (
              <button type="button" className="settings-btn settings-btn-secondary" onClick={auto.retry}>{t("stickerCutAutoRetry")}</button>
            )}
            {shape === "freehand" && outlines.length > 0 && (
              <button type="button" className="settings-btn settings-btn-secondary" onClick={() => setOutlines(outlines.slice(0, -1))}>
                {t("stickerCutUndo")}
              </button>
            )}
            <button type="button" className="settings-btn settings-btn-secondary" onClick={onCancel}>{t("common:cancel")}</button>
            <button type="button" className="settings-btn" disabled={!isUsable} onClick={() => onCut(cut)}>{t("stickerCutAdd")}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function smallCopy(image: HTMLImageElement, size: Size): HTMLCanvasElement {
  const small = document.createElement("canvas");
  Object.assign(small, fitWithin(size.width, size.height, PREVIEW_EDGE * 4, PREVIEW_EDGE * 4));
  small.getContext("2d")?.drawImage(image, 0, 0, small.width, small.height);
  return small;
}

/** Drawn by the same code that makes the sticker, so it is what will be added. */
function CutPreview({ source, cut, size, isShown }: { source: HTMLCanvasElement | null; cut: Cut; size: Size; isShown: boolean }) {
  const { t } = useTranslation("chat");
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const target = canvas.current;
    const ctx = target?.getContext("2d");
    if (!target || !ctx) return;
    const bounds = cutBounds(cut, size);
    // Setting the size clears it as well.
    const scale = PREVIEW_EDGE / Math.max(bounds.width, bounds.height, 1);
    target.width = Math.max(1, Math.round(bounds.width * scale));
    target.height = Math.max(1, Math.round(bounds.height * scale));
    if (isShown && source) drawCut(ctx, source, cut, size);
  });

  return <div className="sticker-cut-preview"><canvas ref={canvas} role="img" aria-label={t("stickerCutPreview")} /></div>;
}

export default StickerCutter;
