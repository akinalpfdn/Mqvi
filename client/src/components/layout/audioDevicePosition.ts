import type { SubmenuSide } from "./AudioDeviceOptions";

const SUBMENU_WIDTH = 280;
const VIEWPORT_MARGIN = 8;

export function submenuSide(popup: { left: number; right: number }, viewportWidth: number): SubmenuSide {
  if (popup.right + SUBMENU_WIDTH <= viewportWidth - VIEWPORT_MARGIN) return "right";
  if (popup.left - SUBMENU_WIDTH >= VIEWPORT_MARGIN) return "left";
  return "inline";
}
