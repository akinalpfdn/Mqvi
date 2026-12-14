/** MobileBottomSheet — Dismiss with a downward pull, the backdrop, or Back. */

import { useBackHandler } from "../../hooks/useBackHandler";
import { useEffect } from "react";
import { useSheetPull } from "../../hooks/useSheetPull";
import { createPortal } from "react-dom";

type MobileBottomSheetProps = {
  isOpen: boolean;
  onClose: () => void;
  onBack?: () => void;
  expanded?: boolean;
  liftChat?: boolean;
  children: React.ReactNode;
};

// A profile can open over the new-chat picker. Only the last sheet releases the body.
let openSheets = 0;
let previousOverflow = "";

function MobileBottomSheet({ isOpen, onClose, onBack, expanded, liftChat, children }: MobileBottomSheetProps) {
  const { sheet, backdrop, slideOut } = useSheetPull(isOpen, onClose, liftChat);
  const dismiss = liftChat ? slideOut : onClose;
  useBackHandler(onBack ?? dismiss, isOpen);
  // Body scroll lock
  useEffect(() => {
    if (isOpen) {
      if (openSheets++ === 0) {
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
      }
      return () => {
        if (--openSheets === 0) document.body.style.overflow = previousOverflow;
      };
    }
  }, [isOpen]);

  return createPortal(
    <>
      <div
        ref={backdrop}
        className={`mobile-bottom-sheet-backdrop${isOpen ? " open" : ""}`}
        onClick={dismiss}
      />
      <div ref={sheet} inert={!isOpen} aria-hidden={!isOpen} className={`mobile-bottom-sheet${expanded ? " expanded" : ""}${isOpen ? " open" : ""}`}>
        <div className="mobile-bottom-sheet-handle" />
        {children}
      </div>
    </>,
    document.body
  );
}

export default MobileBottomSheet;
