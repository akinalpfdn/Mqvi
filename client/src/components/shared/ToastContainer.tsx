/**
 * ToastContainer — Renders stacked toasts at bottom-right. Mounted once in App, for every page.
 * `leading` goes at the head of the same stack (the stream focus offer, given by App), so the two
 * never cover each other.
 */

import type { ReactNode } from "react";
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

  return (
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
    </div>
  );
}

export default ToastContainer;
