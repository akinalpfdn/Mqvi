/** DMMuteDurationPicker — portal popover to select DM mute duration. */

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useDMStore } from "../../stores/dmStore";
import { layoutSize } from "../../utils/layoutSize";

type DMMuteDurationPickerProps = {
  channelId: string;
  x: number;
  y: number;
  onClose: () => void;
};

/** Duration options matching backend format */
const DURATIONS = [
  { key: "mute1Hour", value: "1h" },
  { key: "mute8Hours", value: "8h" },
  { key: "mute1Week", value: "7d" },
  { key: "muteForever", value: "forever" },
] as const;

export function DMMuteOptions({ channelId, onClose, mobile = false }: Pick<DMMuteDurationPickerProps, "channelId" | "onClose"> & { mobile?: boolean }) {
  const { t } = useTranslation("dm");
  const muteDM = useDMStore((s) => s.muteDM);
  return DURATIONS.map((duration) => (
    <button key={duration.value} className={mobile ? "mobile-bs-action" : "mute-picker-btn"}
      onClick={async () => {
        await muteDM(channelId, duration.value);
        onClose();
      }}>
      {t(duration.key)}
    </button>
  ));
}

function DMMuteDurationPicker({ channelId, x, y, onClose }: DMMuteDurationPickerProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on click-outside or Escape
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    }

    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }

    requestAnimationFrame(() => {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleEscape);
    });

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  // Clamp position to viewport
  useEffect(() => {
    if (!menuRef.current) return;

    const menu = menuRef.current;
    const rect = layoutSize(menu); // not getBoundingClientRect: the open animation scales it
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let adjustedX = x;
    let adjustedY = y;

    if (adjustedX + rect.width > viewportW - 8) {
      adjustedX = viewportW - rect.width - 8;
    }
    if (adjustedY + rect.height > viewportH - 8) {
      adjustedY = viewportH - rect.height - 8;
    }

    menu.style.left = `${adjustedX}px`;
    menu.style.top = `${adjustedY}px`;
  }, [x, y]);

  return createPortal(
    <div
      ref={menuRef}
      className="mute-picker"
      style={{ left: x, top: y }}
    >
      <DMMuteOptions channelId={channelId} onClose={onClose} />
    </div>,
    document.body
  );
}

export default DMMuteDurationPicker;
