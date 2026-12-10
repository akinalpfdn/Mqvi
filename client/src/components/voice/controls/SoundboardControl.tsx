/**
 * SoundboardControl — opens the soundboard panel above this button.
 * The sidebar and the voice room each have one; the panel opens at whichever was pressed, and
 * pressing the other moves it there.
 */

import { useCallback, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSoundboardStore } from "../../../stores/soundboardStore";
import SoundboardPanel from "../../soundboard/SoundboardPanel";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type SoundboardControlProps = {
  variant: VoiceControlVariant;
  tourId?: string;
};

const VIEWPORT_MARGIN = 8;

function SoundboardControl({ variant, tourId }: SoundboardControlProps) {
  const { t } = useTranslation("soundboard");
  const anchor = useId();
  const isOpen = useSoundboardStore((s) => s.panelAnchor === anchor);
  const togglePanel = useSoundboardStore((s) => s.togglePanel);
  const closePanel = useSoundboardStore((s) => s.closePanel);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Placed above the button, then clamped into the viewport: when the panel mounts, before paint,
  // and again whenever its size changes — the sounds load after it opens and it grows upwards, which
  // from a button high on the screen (the voice room's) ran it off the top. A 320px panel pinned to a
  // button near the right edge of a phone ran off the screen; it is centred when it cannot sit at
  // the anchor.
  const placePanel = useCallback((el: HTMLDivElement | null) => {
    panelRef.current = el;
    if (!el) return;
    const place = () => {
      const button = buttonRef.current;
      if (!button) return;
      const anchorRect = button.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      let top = anchorRect.top - 6;
      let left = anchorRect.left;
      if (left + rect.width > window.innerWidth - VIEWPORT_MARGIN) {
        left = Math.max(VIEWPORT_MARGIN, (window.innerWidth - rect.width) / 2);
      }
      // translateY(-100%) puts what is on screen at top - height
      if (top - rect.height < VIEWPORT_MARGIN) {
        top = rect.height + VIEWPORT_MARGIN;
      }
      el.style.top = `${top}px`;
      el.style.left = `${left}px`;
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(el);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      // The button toggles on its own click; closing here first would reopen it on that click.
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      closePanel();
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") closePanel();
    }
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [isOpen, closePanel]);

  const classes = VOICE_CONTROL_CLASSES[variant];

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-tour={tourId}
        className={controlClass(classes.button, classes.on, isOpen)}
        onClick={() => togglePanel(anchor)}
        title={t("soundboard")}
        aria-label={t("soundboard")}
        aria-expanded={isOpen}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6zM10 19a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" />
        </svg>
      </button>
      {isOpen &&
        createPortal(
          <div ref={placePanel} className="sb-float-popup" style={{ transform: "translateY(-100%)" }}>
            <SoundboardPanel />
          </div>,
          document.body
        )}
    </>
  );
}

export default SoundboardControl;
