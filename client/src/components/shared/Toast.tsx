import { useRef, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";

type ToastProps = {
  id: string;
  type: "success" | "error" | "warning" | "info";
  message: string;
  isExiting: boolean;
  onDismiss: (id: string) => void;
};

function Toast({ id, type, message, isExiting, onDismiss }: ToastProps) {
  const { t } = useTranslation("common");
  const drag = useRef<{ pointer: number; x: number; y: number; pulling: boolean } | null>(null);

  function start(e: PointerEvent<HTMLDivElement>) {
    if (isExiting || e.button !== 0 || drag.current || (e.target instanceof Element && e.target.closest("button"))) return;
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, pulling: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer || isExiting) return;
    const dy = e.clientY - d.y;
    if (!d.pulling) {
      const dx = Math.abs(e.clientX - d.x);
      if (Math.max(dx, Math.abs(dy)) < 6) return;
      if (dx >= dy) {
        drag.current = null;
        return;
      }
      d.pulling = true;
      e.currentTarget.dataset.dragging = "";
    }
    e.currentTarget.style.translate = "0 " + Math.min(96, Math.max(0, dy)) + "px";
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer || (e.type === "lostpointercapture" && e.target !== e.currentTarget)) return;
    drag.current = null;
    delete e.currentTarget.dataset.dragging;
    if (isExiting) return;
    if (e.type === "pointerup" && d.pulling && e.clientY - d.y > 32) onDismiss(id);
    else e.currentTarget.style.translate = "";
  }

  return (
    <div className={`toast toast-capsule toast-${type}${isExiting ? " toast-exiting" : ""}`} role="alert"
      onPointerDown={start} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={finish} onLostPointerCapture={finish}>
      {/* Icon */}
      <div className="toast-icon">
        <ToastIcon type={type} />
      </div>

      {/* Message */}
      <span className="toast-message">{message}</span>

      {/* Dismiss */}
      <button disabled={isExiting} onClick={() => onDismiss(id)} className="toast-close" aria-label={t("close")} title={t("close")}>
        ✕
      </button>
    </div>
  );
}

/** Icon per toast type. */
function ToastIcon({ type }: { type: ToastProps["type"] }) {
  switch (type) {
    case "success":
      return (
        <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    case "error":
      return (
        <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 9.75l4.5 4.5m0-4.5l-4.5 4.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
    case "warning":
      return (
        <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
        </svg>
      );
    case "info":
      return (
        <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
        </svg>
      );
  }
}

export default Toast;
