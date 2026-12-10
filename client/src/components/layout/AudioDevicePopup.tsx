/**
 * AudioDevicePopup — Discord-style device picker beside the user bar: the options
 * (AudioDeviceOptions) in a popup above the anchor, with the device list opening to the side.
 */

import { useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import AudioDeviceOptions, { type SubmenuSide } from "./AudioDeviceOptions";

export type { SubmenuSide };

const SUBMENU_WIDTH = 280;
const VIEWPORT_MARGIN = 8;

export function submenuSide(popup: { left: number; right: number }, viewportWidth: number): SubmenuSide {
  if (popup.right + SUBMENU_WIDTH <= viewportWidth - VIEWPORT_MARGIN) return "right";
  if (popup.left - SUBMENU_WIDTH >= VIEWPORT_MARGIN) return "left";
  return "inline";
}

type AudioDevicePopupProps = {
  kind: "input" | "output";
  anchorEl: HTMLElement;
  onClose: () => void;
};

function AudioDevicePopup({ kind, anchorEl, onClose }: AudioDevicePopupProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [showDeviceList, setShowDeviceList] = useState(false);
  const [listSide, setListSide] = useState<SubmenuSide>("right");

  // Position popup above anchor
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    const rect = anchorEl.getBoundingClientRect();
    setPos({ top: rect.top - 6, left: rect.left });
  }, [anchorEl]);

  // Clamp to viewport after render
  useEffect(() => {
    if (!popupRef.current || !pos) return;
    const menu = popupRef.current;
    const rect = menu.getBoundingClientRect();
    const vw = window.innerWidth;

    let x = pos.left;
    let y = pos.top;

    // Transform is translateY(-100%) so effective top = y - height
    const effectiveTop = y - rect.height;
    if (effectiveTop < 8) {
      y = rect.height + 8;
    }
    if (x + rect.width > vw - 8) {
      x = vw - rect.width - 8;
    }

    if (x !== pos.left || y !== pos.top) {
      setPos({ top: y, left: x });
    }
  }, [pos]);

  // Measured after the viewport clamp has moved the popup, before paint.
  useLayoutEffect(() => {
    if (!showDeviceList || !popupRef.current) return;
    setListSide(submenuSide(popupRef.current.getBoundingClientRect(), window.innerWidth));
  }, [showDeviceList, pos]);

  // Close on outside click (but ignore clicks on the anchor button — chevron toggles itself)
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (anchorEl.contains(target)) return;
      onClose();
    }
    // Defer one frame so the click that opened the popup doesn't immediately
    // close it. Cancel on cleanup — without this, StrictMode's mount-time
    // setup→cleanup→setup leaks a listener (the rAF fires after cleanup), which
    // later fires onClose with a null popupRef and closes the popup on any click.
    const rafId = requestAnimationFrame(() => {
      document.addEventListener("mousedown", handleClick);
    });
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("mousedown", handleClick);
    };
  }, [onClose, anchorEl]);

  // Close on Escape
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const handleDone = useCallback(() => onClose(), [onClose]);

  if (!pos) return null;

  return createPortal(
    <div
      ref={popupRef}
      className="adp-popup"
      style={{ top: pos.top, left: pos.left, transform: "translateY(-100%)" }}
    >
      <AudioDeviceOptions
        kind={kind}
        isDeviceListOpen={showDeviceList}
        onToggleDeviceList={setShowDeviceList}
        listSide={listSide}
        onDone={handleDone}
      />
    </div>,
    document.body
  );
}

export default AudioDevicePopup;
