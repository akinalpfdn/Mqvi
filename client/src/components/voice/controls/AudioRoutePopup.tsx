/** The panel over the call bar's output button, with its content's icons in line with that button. */
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type PointerEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBackHandler } from "../../../hooks/useBackHandler";

const MARGIN = 8;
/** Clear of the neighbour that peeks out above the button. */
const ABOVE = 26;

type AudioRoutePopupProps = {
  anchorEl: HTMLElement;
  onClose: () => void;
  onPointerDown?: PointerEventHandler<HTMLDivElement>;
  children: ReactNode;
};

export default function AudioRoutePopup({ anchorEl, onClose, onPointerDown, children }: AudioRoutePopupProps) {
  const popup = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  useBackHandler(onClose);

  useLayoutEffect(() => {
    const el = popup.current;
    if (!el) return;
    const place = () => {
      const anchor = anchorEl.getBoundingClientRect();
      const middle = anchor.left + anchor.width / 2;
      const width = el.offsetWidth;
      const column = parseFloat(getComputedStyle(el).getPropertyValue("--route-column")) || 0;
      // The name goes where there is room for it.
      const isMirrored = middle - column / 2 + width > window.innerWidth - MARGIN;
      const left = isMirrored ? middle + column / 2 - width : middle - column / 2;
      el.toggleAttribute("data-mirrored", isMirrored);
      el.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN))}px`;
      el.style.bottom = `${window.innerHeight - anchor.top + ABOVE}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchorEl]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popup.current?.contains(target) && !anchorEl.contains(target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [anchorEl]);

  return createPortal(
    <div ref={popup} className="route-popup" onPointerDown={onPointerDown}>{children}</div>,
    document.body
  );
}
