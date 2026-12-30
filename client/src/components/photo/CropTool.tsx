/** Crops, turns and mirrors. The whole picture is shown, and what stays in a frame. */

import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  chain, cropOfRatio, mirror, moveCrop, quarterTurn, resizeCrop, straighten, turnOf, turnedSize, turnedView, untouched,
  type Edit, type Handle, type Point, type Size,
} from "../../utils/photoEdit";
import PhotoCanvas from "./PhotoCanvas";
import { useBoxSize } from "./useBoxSize";

const RATIOS = [
  { key: "free", ratio: null, label: "photoCropFree" },
  { key: "1:1", ratio: 1, label: null },
  { key: "4:3", ratio: 4 / 3, label: null },
  { key: "16:9", ratio: 16 / 9, label: null },
] as const;
const HANDLES: Handle[] = ["nw", "ne", "se", "sw", "n", "e", "s", "w"];
/** Room for the handles, and the smallest frame, in CSS px. */
const MARGIN = 22;
const LEAST = 56;
/** The slider holds at straight. */
const STRAIGHT = 0.8;

type Props = { source: CanvasImageSource; size: Size; edit: Edit; onCancel: () => void; onDone: (edit: Edit) => void };

export default function CropTool({ source, size, edit, onCancel, onDone }: Props) {
  const { t } = useTranslation("chat");
  const [draft, setDraft] = useState(edit);
  const [shape, setShape] = useState<(typeof RATIOS)[number]["key"]>("free");
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const room = useBoxSize(box);
  const fingers = useRef(new Map<number, Point>());
  const grab = useRef<{ handle: Handle | null; look: Edit["look"]; at: Point; span: number } | null>(null);

  const { look } = draft;
  const { crop } = look;
  const turn = turnOf(look);
  const whole = turnedSize(size, turn);
  const scale = room ? Math.min((room.width - MARGIN * 2) / whole.width, (room.height - MARGIN * 2) / whole.height) : 0;
  const width = whole.width * scale, height = whole.height * scale;
  const { quarter, angle } = look;
  const view = useMemo(() => chain(turnedView({ quarter, angle }, size), [scale, 0, 0, scale, width / 2, height / 2]), [quarter, angle, size, scale, width, height]);
  // A lying shape for a lying frame, a standing one for a standing frame.
  const wanted = RATIOS.find((r) => r.key === shape)?.ratio ?? null;
  const ratio = wanted && crop.width < crop.height ? 1 / wanted : wanted;

  function pickShape(next: (typeof RATIOS)[number]) {
    // Once more on the same one lays it down or stands it up.
    const lies = next.key === shape ? crop.width < crop.height : crop.width >= crop.height;
    setShape(next.key);
    if (next.ratio) setDraft({ ...draft, look: { ...look, crop: cropOfRatio(lies ? next.ratio : 1 / next.ratio, look, size) } });
  }

  const middle = (): { at: Point; span: number } => {
    const [a, b] = Array.from(fingers.current.values());
    return b ? { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, span: Math.hypot(a.x - b.x, a.y - b.y) } : { at: a, span: 0 };
  };

  function handleDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    if (e.isPrimary) fingers.current.clear();
    if (fingers.current.size === 2) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const handle = fingers.current.size === 1 ? ((e.target as HTMLElement).dataset.handle as Handle | undefined) ?? null : null;
    grab.current = { handle, look, ...middle() };
  }

  function handleMove(e: React.PointerEvent) {
    const from = grab.current;
    if (!from || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = middle();
    const by = { x: (now.at.x - from.at.x) / scale, y: (now.at.y - from.at.y) / scale };
    const least = LEAST / scale;
    let next = from.look.crop;
    if (from.handle) next = resizeCrop(next, from.handle, by, ratio, size, turn, least);
    else {
      if (from.span && now.span) {
        const grown = (now.span / from.span - 1) / 2;
        const shape = next.width / next.height;
        // From the middle: each of two corners takes half.
        next = resizeCrop(next, "se", { x: next.width * grown, y: next.height * grown }, shape, size, turn, least);
        next = resizeCrop(next, "nw", { x: -from.look.crop.width * grown, y: -from.look.crop.height * grown }, shape, size, turn, least);
      }
      next = moveCrop(next, by, size, turn);
    }
    setDraft({ ...draft, look: { ...look, crop: next } });
  }

  function handleEnd(e: React.PointerEvent) {
    fingers.current.delete(e.pointerId);
    grab.current = fingers.current.size ? { handle: null, look, ...middle() } : null;
  }

  return (
    <>
      <div ref={setBox} className="photo-stage photo-cropping" onPointerDown={handleDown} onPointerMove={handleMove} onPointerUp={handleEnd} onPointerCancel={handleEnd}>
        {scale > 0 && (
          <div className="photo-crop-area" style={{ width, height }}>
            <PhotoCanvas source={source} size={size} edit={draft} view={view} width={width} height={height} label={t("photo")} />
            <div className="photo-crop-frame" style={{
              left: width / 2 + (crop.x - crop.width / 2) * scale, top: height / 2 + (crop.y - crop.height / 2) * scale,
              width: crop.width * scale, height: crop.height * scale,
            }}>
              {HANDLES.map((handle) => <span key={handle} data-handle={handle} />)}
            </div>
          </div>
        )}
      </div>
      <div className="photo-panel">
        <div className="photo-row">
          <button type="button" className="shot-btn" aria-label={t("photoTurn")} title={t("photoTurn")}
            onClick={() => setDraft({ ...draft, look: quarterTurn(look) })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5v5h-5M19.5 10a8 8 0 1 0 .5 4" /></svg>
          </button>
          <input type="range" min={-45} max={45} step={0.5} value={look.angle} aria-label={t("photoStraighten")}
            onChange={(e) => {
              const angle = Number(e.target.value);
              setDraft({ ...draft, look: straighten(look, Math.abs(angle) < STRAIGHT ? 0 : angle, size) });
            }} />
          <button type="button" className="shot-btn" aria-label={t("photoMirror")} title={t("photoMirror")} aria-pressed={look.mirrored}
            onClick={() => setDraft(mirror(draft, size))}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M8.5 7 3 17h5.5zM15.5 7 21 17h-5.5z" /></svg>
          </button>
        </div>
        <div className="photo-row photo-chips" role="radiogroup" aria-label={t("photoCropShape")}>
          {RATIOS.map((option) => (
            <button key={option.key} type="button" role="radio" aria-checked={shape === option.key} onClick={() => pickShape(option)}>
              {option.label ? t(option.label) : option.key}
            </button>
          ))}
        </div>
        <div className="photo-row photo-ends">
          <button type="button" className="photo-text-btn" onClick={onCancel}>{t("common:cancel")}</button>
          <button type="button" className="photo-text-btn" onClick={() => {
            setShape("free");
            // Everything of the crop, nothing of what was put on the photo.
            const upright = look.mirrored ? mirror(draft, size) : draft;
            setDraft({ ...upright, look: untouched(size).look });
          }}>{t("photoReset")}</button>
          <button type="button" className="shot-done" onClick={() => onDone(draft)}>{t("photoDone")}</button>
        </div>
      </div>
    </>
  );
}
