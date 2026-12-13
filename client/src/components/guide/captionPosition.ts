const CAPTION_GAP = 12;
const CAPTION_WIDTH = 260;
const EDGE = 8;

type Hole = { top: number; left: number; width: number; height: number };

/**
 * Where the caption goes, without knowing its height: beside the target when there is room,
 * otherwise above or below it. A target in the lower half anchors the caption by its bottom edge
 * so it grows upwards; one in the upper half anchors it by its top. Either way it stays on screen.
 */
export function captionPosition(hole: Hole, vw: number, vh: number): React.CSSProperties {
  const lowerHalf = hole.top + hole.height / 2 > vh / 2;
  const fitsRight = hole.left + hole.width + CAPTION_GAP + CAPTION_WIDTH <= vw - EDGE;
  if (fitsRight) {
    const left = hole.left + hole.width + CAPTION_GAP;
    return lowerHalf
      ? { left, bottom: Math.max(EDGE, vh - (hole.top + hole.height)) }
      : { left, top: Math.max(EDGE, hole.top) };
  }
  const left = Math.max(EDGE, Math.min(hole.left, vw - CAPTION_WIDTH - EDGE));
  return lowerHalf
    ? { left, bottom: Math.max(EDGE, vh - hole.top + CAPTION_GAP) }
    : { left, top: Math.min(vh - EDGE, hole.top + hole.height + CAPTION_GAP) };
}
