/** MuteDurationPicker — Portal popover for server mute duration selection. */

import { useEffect, useRef } from "react";
import MobileBottomSheet from "../shared/MobileBottomSheet";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useServerStore } from "../../stores/serverStore";
import { useToastStore } from "../../stores/toastStore";
import { layoutSize } from "../../utils/layoutSize";

type MuteDurationPickerProps = {
  phone?: boolean;
  serverId: string;
  x: number;
  y: number;
  onClose: () => void;
};

const DURATIONS = [
  { key: "mute1Hour", value: "1h" },
  { key: "mute8Hours", value: "8h" },
  { key: "mute1Week", value: "7d" },
  { key: "muteForever", value: "forever" },
] as const;

function MuteDurationPicker({ phone, serverId, x, y, onClose }: MuteDurationPickerProps) {
  const { t } = useTranslation("servers");
  const muteServer = useServerStore((s) => s.muteServer);
  const addToast = useToastStore((s) => s.addToast);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    }

    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }

    const frame = requestAnimationFrame(() => {
      if (!phone) document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleEscape);
    });

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [onClose, phone]);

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

  async function handleSelect(duration: string) {
    const ok = await muteServer(serverId, duration);
    if (ok) {
      addToast("success", t("serverMuted"));
    }
    onClose();
  }

  const options = DURATIONS.map((d) => (
    <button key={d.value} className={phone ? "mobile-bs-action" : "mute-picker-btn"}
      onClick={() => handleSelect(d.value)}>
      {t(d.key)}
    </button>
  ));
  if (phone) return <MobileBottomSheet isOpen expanded onClose={onClose}>
    <section role="dialog" aria-label={t("muteServer")}>{options}</section>
  </MobileBottomSheet>;

  return createPortal(
    <div
      ref={menuRef}
      className="mute-picker"
      style={{ left: x, top: y }}
    >
      {options}
    </div>,
    document.body
  );
}

export default MuteDurationPicker;
