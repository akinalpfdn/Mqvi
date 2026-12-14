/**
 * MobileDrawer — Slide-in drawer from left or right edge.
 *
 * Portaled to document.body. Locks body scroll while open.
 * Backdrop click or swipe in closing direction closes the drawer.
 *
 * Its cards are frosted glass, as on desktop, while it slides too (see .mobile-drawer in CSS).
 */

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useSwipeGesture } from "../../hooks/useSwipeGesture";

type MobileDrawerProps = {
  isOpen: boolean;
  onClose: () => void;
  side: "left" | "right";
  preview?: boolean;
  drawerRef?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
};

function MobileDrawer({ isOpen, onClose, side, children, preview, drawerRef }: MobileDrawerProps) {
  // Lock body scroll while open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = "";
      };
    }
  }, [isOpen]);

  // Swipe to close: left drawer → swipe left, right drawer → swipe right
  const swipeHandlers = useSwipeGesture({
    onSwipeLeft: side === "left" ? onClose : undefined,
    onSwipeRight: side === "right" ? onClose : undefined,
    threshold: 30,
    velocityThreshold: 0.15,
  });

  return createPortal(
    <>
      <div
        className={`mobile-drawer-backdrop${isOpen ? " open" : ""}`}
        onClick={onClose}
      />
      <div
        ref={drawerRef}
        inert={!isOpen}
        data-preview={preview || undefined}
        className={`mobile-drawer ${side}${isOpen ? " open" : ""}`}
        {...swipeHandlers}
        onTouchStart={(e) => {
          // Profile sheets are portals. Swiping there must not close the drawer behind them.
          if (e.currentTarget.contains(e.target as Node)) swipeHandlers.onTouchStart(e);
          else swipeHandlers.onTouchCancel();
        }}
      >
        {children}
      </div>
    </>,
    document.body
  );
}

export default MobileDrawer;
