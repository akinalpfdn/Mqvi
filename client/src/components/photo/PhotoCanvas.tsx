import { useLayoutEffect, useRef, type CSSProperties, type Ref } from "react";
import { chain, type Edit, type Matrix, type Size } from "../../utils/photoEdit";
import { paintPhoto } from "../../utils/photoPaint";

type Props = {
  source: CanvasImageSource;
  size: Size;
  edit: Edit;
  /** From the picture's pixels to this canvas, in CSS px. Kept while it is the same: a new one is drawn again. */
  view: Matrix;
  width: number;
  height: number;
  ref?: Ref<HTMLCanvasElement>;
  label: string;
};

/** The photo with everything on it, drawn by what makes the file too. */
export default function PhotoCanvas({ source, size, edit, view, width, height, ref, label }: Props) {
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
  return <canvas ref={(el) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  }} className="photo-canvas" style={style} role="img" aria-label={label} />;
}
