/**
 * Draggable divider between two shares or cameras.
 *
 * Uses Pointer Events API with pointer capture so fast drags don't lose the handle.
 * Reports pixel deltas to parent which converts them to percentages.
 */

import { useRef, useCallback, type CSSProperties } from "react";

type ScreenShareResizeHandleProps = {
  direction: "vertical" | "horizontal";
  /** Called during drag with pixel delta */
  onResize: (delta: number) => void;
  style?: CSSProperties;
  onReset?: () => void;
};

function ScreenShareResizeHandle({ direction, onResize, onReset, style }: ScreenShareResizeHandleProps) {
  // Refs instead of state to avoid re-renders on every mouse move
  const lastPosRef = useRef(0);
  const pointer = useRef<number | null>(null);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || pointer.current !== null) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current = e.pointerId;
      lastPosRef.current = direction === "vertical" ? e.clientY : e.clientX;
      e.preventDefault();
    },
    [direction]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointer.current !== e.pointerId) return;

      const currentPos = direction === "vertical" ? e.clientY : e.clientX;
      const delta = currentPos - lastPosRef.current;
      lastPosRef.current = currentPos;

      if (delta !== 0) {
        onResize(delta);
      }
    },
    [direction, onResize]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointer.current === e.pointerId) pointer.current = null;
    },
    []
  );

  const handleClass = `screen-share-resize ${direction}`;

  return (
    <div
      className={handleClass}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      onDoubleClick={onReset}
      style={{ ...style, touchAction: "none" }}
    >
      <div className="screen-share-resize-line" />
    </div>
  );
}

export default ScreenShareResizeHandle;
