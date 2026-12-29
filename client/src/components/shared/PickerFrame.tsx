/**
 * PickerFrame — the surface the GIF and sticker pickers open on: anchored to their button, a sheet over a narrow chat
 * column, or docked in the phone's composer drawer.
 */

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPicker } from "../../hooks/useAnchoredPicker";
import { useNarrowChat } from "../../hooks/useNarrowChat";

type PickerFrameProps = {
  docked?: boolean;
  onClose: () => void;
  children: ReactNode;
};

function PickerFrame({ docked = false, onClose, children }: PickerFrameProps) {
  const narrow = useNarrowChat();
  const pickerRef = useRef<HTMLDivElement>(null);
  const { markerRef, box } = useAnchoredPicker(!docked && !narrow, pickerRef);

  // Close on click outside
  useEffect(() => {
    if (docked) return;
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      // Its own button toggles it: closing here would let the click that follows open it again.
      if (markerRef.current?.parentElement?.contains(target)) return;
      if (pickerRef.current && !pickerRef.current.contains(target)) {
        onClose();
      }
    }
    const timer = setTimeout(() => {
      document.addEventListener("mousedown", handleClickOutside);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [onClose, docked, markerRef]);

  // The phone drawer handles Escape and Back together.
  useEffect(() => {
    if (docked) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, docked]);

  // Hidden until measured — one frame at the wrong coordinates reads as a flicker.
  let style: CSSProperties | undefined;
  if (!docked && !narrow) {
    style = box
      ? ({ top: box.top, left: box.left, "--gif-picker-max-h": `${box.maxHeight}px` } as CSSProperties)
      : { visibility: "hidden" };
  }

  const content = (
    <div
      className={docked ? "phone-gif-picker" : `gif-picker ${narrow ? "gif-picker-sheet" : "gif-picker-anchored"}`}
      ref={pickerRef}
      style={style}
    >
      {children}
    </div>
  );

  if (docked) return content;

  // Portaled either way to escape `.chat-area`'s overflow/containment. The marker span stays
  // behind so the anchored variant can still find the button it belongs to.
  if (narrow) {
    return createPortal(
      <>
        <div className="picker-backdrop" onClick={onClose} />
        {content}
      </>,
      document.body
    );
  }

  return (
    <>
      <span ref={markerRef} className="picker-marker" aria-hidden="true" />
      {createPortal(content, document.body)}
    </>
  );
}

export default PickerFrame;
