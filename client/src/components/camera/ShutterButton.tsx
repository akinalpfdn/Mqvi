import { useRef } from "react";
import { useTranslation } from "react-i18next";

/** A press shorter than this is a photo. */
const HOLD_MS = 300;
/** Sliding up this far from the button while recording goes through the whole zoom. */
const ZOOM_TRAVEL = 280;

type Props = {
  disabled: boolean;
  isRecording: boolean;
  onPhoto: () => void;
  onHold: (isHeld: () => boolean) => void;
  onRelease: () => void;
  /** 0 at the button, 1 at the end of the slide. */
  onSlide: (part: number) => void;
};

/** Tap for a photo, hold for a video, slide up to come closer. */
export default function ShutterButton({ disabled, isRecording, onPhoto, onHold, onRelease, onSlide }: Props) {
  const { t } = useTranslation("chat");
  const press = useRef<{ id: number; y: number; timer: number; held: boolean } | null>(null);

  function handleDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (disabled || e.button !== 0) return;
    if (press.current) {
      // A second finger. The first one of a new touch means that the last lift was never told.
      if (!e.isPrimary) return;
      clearTimeout(press.current.timer);
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const now = { id: e.pointerId, y: e.clientY, held: false, timer: 0 };
    now.timer = window.setTimeout(() => {
      now.held = true;
      onHold(() => press.current === now);
    }, HOLD_MS);
    press.current = now;
  }

  function handleMove(e: React.PointerEvent) {
    const now = press.current;
    if (now?.held && e.pointerId === now.id) onSlide(Math.min(1, Math.max(0, (now.y - e.clientY) / ZOOM_TRAVEL)));
  }

  function end(e: React.PointerEvent, isLifted: boolean) {
    const now = press.current;
    if (!now || e.pointerId !== now.id) return;
    press.current = null;
    clearTimeout(now.timer);
    if (now.held) onRelease();
    else if (isLifted) onPhoto();
  }

  return (
    <button
      type="button"
      className="shot-shutter"
      data-recording={isRecording}
      // Not `disabled`: such a button may not hear of the finger that is still on it.
      aria-disabled={disabled && !isRecording}
      aria-label={t(isRecording ? "shotStop" : "shotTake")}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={(e) => end(e, true)}
      onPointerCancel={(e) => end(e, false)}
      onLostPointerCapture={(e) => end(e, false)}
      onContextMenu={(e) => e.preventDefault()}
      // Keyboard and screen readers have no pointer: a photo.
      onClick={(e) => { if (e.detail === 0 && !disabled) onPhoto(); }}
    >
      <span />
    </button>
  );
}
