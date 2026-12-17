import { createContext, useContext, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { DirectCallContext } from "./directCall";

type PrivateView = { preview?: string; swap?: () => void };
export const PrivateViewContext = createContext<PrivateView | null>(null);

export function usePrivateView(ids: string[], bothVisible: boolean, compact: boolean): PrivateView | null {
  const call = useContext(DirectCallContext);
  const me = useAuthStore((s) => s.user?.id);
  const [swappedCall, setSwappedCall] = useState<string | null>(null);

  // Two remaining members of a group never opt into the private call layout.
  const privatePair = call?.layout === "one-to-one" && call.status === "active" &&
    ids.length === 2 && call.caller_id !== call.receiver_id &&
    ids.includes(call.caller_id) && ids.includes(call.receiver_id);
  const eligible = privatePair && !!me && ids.includes(me);
  if (swappedCall && (!eligible || !bothVisible || swappedCall !== call?.id)) setSwappedCall(null);
  if (!eligible) return null;
  if (compact) return {};

  const peer = me === call.caller_id ? call.receiver_id : call.caller_id;
  return {
    preview: swappedCall ? peer : me,
    swap: bothVisible ? () => setSwappedCall(swappedCall ? null : call.id) : undefined,
  };
}

type Drag = { id: number; x: number; y: number; left: number; top: number; grid: HTMLElement };

/** Move the box, never the underlying track. CSS clamps it on resize, rotation and swap. */
export function useCameraPreview(id: string, onFocus: () => void) {
  const view = useContext(PrivateViewContext);
  const { t } = useTranslation("voice");
  const drag = useRef<Drag | null>(null);
  const moved = useRef(false);
  if (view?.preview !== id) return undefined;

  const label = view.swap ? t("swapCameras") : t("focusCamera");
  const release = (e: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id === e.pointerId) drag.current = null;
  };
  return {
    "aria-label": label,
    "aria-pressed": undefined,
    title: label,
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || drag.current) return;
      const tile = e.currentTarget.closest<HTMLElement>("[data-preview]");
      const grid = tile?.parentElement;
      if (!grid || !tile) return;
      const box = tile.getBoundingClientRect();
      const bounds = grid.getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      moved.current = false;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY,
        left: box.left - bounds.left, top: box.top - bounds.top, grid };
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const start = drag.current;
      if (!start || start.id !== e.pointerId) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved.current && Math.hypot(dx, dy) < 5) return;
      moved.current = true;
      start.grid.style.setProperty("--pip-x", (start.left + dx) + "px");
      start.grid.style.setProperty("--pip-y", (start.top + dy) + "px");
    },
    onPointerUp: release,
    onPointerCancel: release,
    onLostPointerCapture: release,
    onClick(e: MouseEvent<HTMLButtonElement>) {
      if (!moved.current || e.detail === 0) (view.swap ?? onFocus)();
    },
    onDoubleClick: undefined,
  };
}
