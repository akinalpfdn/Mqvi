/**
 * ToastContainer — Renders stacked toasts at bottom-right. Mounted once in App, for every page.
 * The stream focus offer sits in the same stack, so the two never cover each other.
 */

import { useToastStore } from "../../stores/toastStore";
import Toast from "./Toast";
import StreamFocusHint from "../voice/StreamFocusHint";
import { useStreamFocusStore } from "../../stores/streamFocusStore";

function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);
  const isHintVisible = useStreamFocusStore((s) => s.isHintVisible);

  if (toasts.length === 0 && !isHintVisible) return null;

  return (
    <div className="toast-container">
      <StreamFocusHint />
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
