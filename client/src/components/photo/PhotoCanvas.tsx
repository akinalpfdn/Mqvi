import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { chain, type Edit, type Matrix, type Size } from "../../utils/photoEdit";
import { paintPhoto } from "../../utils/photoPaint";

type Props = {
  /** Null over a video: only what lies on it is drawn. */
  source: CanvasImageSource | null;
  size: Size;
  edit: Edit;
  /** From the picture's pixels to this canvas, in CSS px. Kept while it is the same: a new one is drawn again. */
  view: Matrix;
  width: number;
  height: number;
  /** Absent for a layer: the video under it has the name. */
  label?: string;
};

/** The photo with everything on it, drawn by what makes the file too. */
export default function PhotoCanvas({ source, size, edit, view, width, height, label }: Props) {
  const own = useRef<HTMLCanvasElement>(null);
  const sheet = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = own.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const sharp = Math.min(window.devicePixelRatio || 1, 3);
    const wide = Math.max(1, Math.round(width * sharp)), high = Math.max(1, Math.round(height * sharp));
    // Setting the size clears it, which would show while a finger moves.
    if (canvas.width !== wide || canvas.height !== high) Object.assign(canvas, { width: wide, height: high });
    paintPhoto(ctx, source, size, edit, chain(view, [sharp, 0, 0, sharp, 0, 0]), () => (sheet.current ??= document.createElement("canvas")));
  }, [source, size, edit, view, width, height]);

  const style: CSSProperties = { width, height };
  return <canvas ref={own} className="photo-canvas" style={style} role={label ? "img" : undefined} aria-label={label} aria-hidden={!label || undefined} />;
}
