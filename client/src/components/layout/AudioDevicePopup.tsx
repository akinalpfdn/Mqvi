/**
 * AudioDevicePopup — Discord-style device picker beside the user bar: the options
 * (AudioDeviceOptions) in a popup above the anchor, with the device list opening to the side.
 */

import { useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import AudioDeviceOptions, { type SubmenuSide } from "./AudioDeviceOptions";

import { submenuSide } from "./audioDevicePosition";

export type { SubmenuSide };

type AudioDevicePopupProps = {
  kind: "input" | "output";
  anchorEl: HTMLElement;
  onClose: () => void;
};

function AudioDevicePopup({ kind, anchorEl, onClose }: AudioDevicePopupProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [showDeviceList, setShowDeviceList] = useState(false);
  const [listSide, setListSide] = useState<SubmenuSide>("right");

  useLayoutEffect(() => {
    const menu = popupRef.current;
    if (!menu) return;
    const anchor = anchorEl.getBoundingClientRect();
    const rect = menu.getBoundingClientRect();
    // The popup is translated up by its own height.
    menu.style.top = Math.max(anchor.top - 6, rect.height + 8) + "px";
    menu.style.left = Math.max(8, Math.min(anchor.left, window.innerWidth - rect.width - 8)) + "px";
    if (showDeviceList) {
      setListSide(submenuSide(menu.getBoundingClientRect(), window.innerWidth));
    }
  }, [anchorEl, showDeviceList, listSide]);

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

  return createPortal(
    <div
      ref={popupRef}
      className="adp-popup"
      style={{ transform: "translateY(-100%)" }}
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
