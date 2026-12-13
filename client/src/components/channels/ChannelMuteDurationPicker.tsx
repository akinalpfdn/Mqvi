/** ChannelMuteDurationPicker — Portal popover for channel mute duration selection. */

import PhoneActionSheet from "../shared/PhoneActionSheet";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useChannelStore } from "../../stores/channelStore";
import { useToastStore } from "../../stores/toastStore";
import { layoutSize } from "../../utils/layoutSize";

type ChannelMuteDurationPickerProps = {
  phone?: boolean;
  channelId: string;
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

function ChannelMuteDurationPicker({ phone, channelId, x, y, onClose }: ChannelMuteDurationPickerProps) {
  const { t } = useTranslation("channels");
  const muteChannel = useChannelStore((s) => s.muteChannel);
  const addToast = useToastStore((s) => s.addToast);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    if (phone) return;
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
    const ok = await muteChannel(channelId, duration);
    if (ok) {
      addToast("success", t("channelMuted"));
    }
    if (!phone) onClose();
  }

  if (phone) return <PhoneActionSheet title={t("muteChannel")} onClose={onClose}
    items={DURATIONS.map((d) => ({ label: t(d.key), onClick: () => handleSelect(d.value) }))} />;

  return createPortal(
    <div
      ref={menuRef}
      className="mute-picker"
      style={{ left: x, top: y }}
    >
      {DURATIONS.map((d) => (
        <button
          key={d.value}
          className="mute-picker-btn"
          onClick={() => handleSelect(d.value)}
        >
          {t(d.key)}
        </button>
      ))}
    </div>,
    document.body
  );
}

export default ChannelMuteDurationPicker;
