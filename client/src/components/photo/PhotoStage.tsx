/** The photo being edited: fingers draw on it, or move, turn and grow what lies on it. */

import { useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { apply, cropView, halfOf, invert, itemAt, pinchItem, type Edit, type Item, type Label, type Matrix, type Point, type Size, type Stroke, type Tool } from "../../utils/photoEdit";
import { layOut } from "../../utils/photoPaint";
import LayerStack from "./LayerStack";
import PhotoCanvas from "./PhotoCanvas";

export type Brush = { tool: Tool; color: string; /** CSS px. */ width: number };

type Props = {
  ref: Ref<HTMLDivElement>;
  /** CSS px for a pixel of the photo. 0 until the room is known. */
  scale: number;
  source: CanvasImageSource;
  /** Draws the video that lies there instead of the source. */
  video?: (view: Matrix) => ReactNode;
  size: Size;
  edit: Edit;
  /** Set while drawing; null moves things. */
  brush: Brush | null;
  /** A text that is open in its field and not drawn meanwhile. */
  hiddenId: number | null;
  /** A step, on what the edit is by then. */
  onCommit: (by: (edit: Edit) => Edit) => void;
  onEditText: (label: Label) => void;
  /** Touched where nothing lies. */
  onTap?: () => void;
  /** While something is drawn or moved, whatever lies over the photo makes way. */
  onHandsOn: (isOn: boolean) => void;
};

/** Around a small item, so that a finger finds it. CSS px. */
const SLACK = 14;
/** A finger that moved less than this only touched. */
const SLOP = 6;
/** Steps of a drawn line. */
const LINE_STEP = 2;
/** No side of an item gets smaller than this on the screen, or larger than this many times the photo. */
const LEAST_SIDE = 24;
const MOST_TIMES = 3;

type Held = { item: Item; at: Point; fingers: [Point, Point] | null; moved: boolean };

export default function PhotoStage({ ref, scale, source, video, size, edit, brush, hiddenId, onCommit, onEditText, onTap, onHandsOn }: Props) {
  const { t } = useTranslation("chat");
  const area = useRef<HTMLDivElement>(null);
  const bin = useRef<HTMLDivElement>(null);
  const [stroke, setStroke] = useState<Stroke | null>(null);
  /** The item under the fingers as it is now. */
  const [live, setLive] = useState<Item | null>(null);
  const [isOverBin, setIsOverBin] = useState(false);
  const held = useRef<Held | null>(null);
  /** The only finger, beside everything and not moved yet. */
  const tap = useRef<{ x: number; y: number } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  const { look } = edit;
  const { crop } = look;
  const view = useMemo(() => cropView(look, size, scale), [look, size, scale]);
  const shown = useMemo((): Edit => {
    const items = edit.items.filter((item) => item.id !== hiddenId && item.id !== live?.id);
    // What is held lies on top.
    return { ...edit, items: live ? [...items, live] : items, strokes: stroke ? [...edit.strokes, stroke] : edit.strokes };
  }, [edit, hiddenId, live, stroke]);

  const width = crop.width * scale, height = crop.height * scale;

  function onPhoto(client: { x: number; y: number }): Point {
    const box = area.current?.getBoundingClientRect();
    return apply(invert(view), { x: client.x - (box?.left ?? 0), y: client.y - (box?.top ?? 0) });
  }
  const pair = (): [Point, Point] => {
    const [a, b] = Array.from(fingers.current.values());
    return [onPhoto(a), onPhoto(b)];
  };

  function hold(item: Item, at: Point, two: [Point, Point] | null, moved: boolean) {
    held.current = { item, at, fingers: two, moved };
  }

  function handleDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !scale) return;
    // The first touch beside a field only puts the keyboard away.
    if (document.activeElement instanceof HTMLTextAreaElement) return document.activeElement.blur();
    if (e.isPrimary) fingers.current.clear();
    if (fingers.current.size === 2) return;
    const client = { x: e.clientX, y: e.clientY };
    fingers.current.set(e.pointerId, client);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const at = onPhoto(client);
    if (brush) {
      // A second finger is a mistake of the hand, not a line.
      onHandsOn(fingers.current.size === 1);
      setStroke(fingers.current.size === 1 ? { tool: brush.tool, color: brush.color, width: brush.width / scale, points: [at] } : null);
      return;
    }
    const known = held.current && (live ?? held.current.item);
    const item = known ?? itemAt(edit.items, at, SLACK / scale, layOut);
    tap.current = !item && fingers.current.size === 1 ? client : null;
    if (item) hold(item, at, fingers.current.size === 2 ? pair() : null, !!held.current?.moved);
  }

  function handleMove(e: React.PointerEvent) {
    const from = fingers.current.get(e.pointerId);
    if (!from) return;
    const client = { x: e.clientX, y: e.clientY };
    if (stroke) {
      // A quick hand makes several steps between two pictures of the screen.
      const steps = e.nativeEvent.getCoalescedEvents?.() ?? [];
      const places = (steps.length ? steps : [e]).map((step) => onPhoto({ x: step.clientX, y: step.clientY }));
      return setStroke((now) => now && { ...now, points: places.reduce((points, at) => {
        const last = points[points.length - 1];
        return Math.hypot(at.x - last.x, at.y - last.y) * scale >= LINE_STEP ? [...points, at] : points;
      }, now.points) });
    }
    if (tap.current && Math.hypot(client.x - tap.current.x, client.y - tap.current.y) >= SLOP) tap.current = null;
    const now = held.current;
    if (!now) return;
    if (!now.moved && Math.hypot(client.x - from.x, client.y - from.y) < SLOP) return;
    if (!now.moved) onHandsOn(true);
    now.moved = true;
    fingers.current.set(e.pointerId, client);
    if (now.fingers) {
      const { width, height } = halfOf({ ...now.item, scale: 2 }, layOut);
      setLive(pinchItem(now.item, now.fingers, pair(), {
        least: LEAST_SIDE / scale / Math.max(width, height),
        most: (Math.max(crop.width, crop.height) * MOST_TIMES) / Math.max(width, height),
      }));
      return setIsOverBin(false);
    }
    const at = onPhoto(client);
    setLive({ ...now.item, x: now.item.x + at.x - now.at.x, y: now.item.y + at.y - now.at.y });
    const box = bin.current?.getBoundingClientRect();
    setIsOverBin(!!box && client.x >= box.left && client.x <= box.right && client.y >= box.top && client.y <= box.bottom);
  }

  function handleEnd(e: React.PointerEvent) {
    if (!fingers.current.delete(e.pointerId)) return;
    if (stroke) {
      onHandsOn(false);
      if (e.type === "pointerup") onCommit((now) => ({ ...now, strokes: [...now.strokes, stroke] }));
      return setStroke(null);
    }
    if (tap.current && e.type === "pointerup") onTap?.();
    tap.current = null;
    const now = held.current;
    if (!now) return;
    const [left] = fingers.current.values();
    // The finger that stays goes on moving it from here.
    if (left) return hold(live ?? now.item, onPhoto(left), null, now.moved);
    held.current = null;
    onHandsOn(false);
    if (live) onCommit((by) => {
      const others = by.items.filter((item) => item.id !== live.id);
      return { ...by, items: isOverBin ? others : [...others, live] };
    });
    else if (e.type === "pointerup" && now.item.kind === "text") onEditText(now.item);
    setLive(null);
    setIsOverBin(false);
  }

  return (
    <div ref={ref} className="photo-stage" data-drawing={!!brush} onPointerDown={handleDown} onPointerMove={handleMove}
      onPointerUp={handleEnd} onPointerCancel={handleEnd}>
      {scale > 0 && (
        <div ref={area} className="photo-area" style={{ width, height }}>
          {video ? <>
            {video(view)}
            <LayerStack size={size} edit={shown} view={view} width={width} height={height} />
          </> : <PhotoCanvas source={source} size={size} edit={shown} view={view} width={width} height={height} label={t("photo")} />}
        </div>
      )}
      {live && (
        <div ref={bin} className="photo-bin" data-over={isOverBin} aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></svg>
        </div>
      )}
    </div>
  );
}
