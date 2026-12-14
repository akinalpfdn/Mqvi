/**
 * ToastContainer — Renders stacked toasts at bottom-right. Mounted once in App, for every page.
 * `leading` goes at the head of the same stack (the stream focus offer, given by App), so the two
 * never cover each other.
 */

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useToastStore } from "../../stores/toastStore";
import Toast from "./Toast";

type ToastContainerProps = {
  /** Shown above the toasts; null when there is nothing to show. */
  leading?: ReactNode;
};

function ToastContainer({ leading = null }: ToastContainerProps) {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);

  if (toasts.length === 0 && !leading) return null;

  // Shared content makes #root inert while its viewer can still report a copy or download.
  return createPortal(
    <div className="toast-container">
      {leading}
      {toasts.map((toast) => (
        <Toast
          key={toast.id}
          id={toast.id}
          type={toast.type}
          message={toast.message}
          isExiting={toast.isExiting}
          onDismiss={removeToast}
        />
      ))}
    </div>,
    document.body,
  );
}

export default ToastContainer;
