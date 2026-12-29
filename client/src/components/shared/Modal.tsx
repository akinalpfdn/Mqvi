/**
 * Modal — Reusable modal. Closes on backdrop click or Escape. Locks body scroll.
 */

import { useBackHandler } from "../../hooks/useBackHandler";
import { useEffect, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";

type ModalProps = {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** What Escape and Back do instead of closing. */
  onStep?: () => void;
  /** Before the title, such as a way back. */
  before?: ReactNode;
  /** Between the title and the cross. */
  actions?: ReactNode;
  children: ReactNode;
};

function Modal({ isOpen, onClose, title, onStep = onClose, before, actions, children }: ModalProps) {
  useBackHandler(onStep, isOpen);
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape") onStep();
    },
    [onStep]
  );

  useEffect(() => {
    if (!isOpen) return;

    document.addEventListener("keydown", handleKeyDown);
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = "";
    };
  }, [isOpen, handleKeyDown]);

  if (!isOpen) return null;

  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      {/* Stop click propagation to backdrop */}
      <div className="modal-card modal-card-framed" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="modal-header">
          {before}
          <h2 className="modal-title">{title}</h2>
          {actions}
          <button onClick={onClose} className="toast-close">
            ✕
          </button>
        </div>

        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body
  );
}

export default Modal;
