/**
 * ContextMenu — Portal-rendered right-click menu.
 * Auto-adjusts position to stay within viewport.
 * Closes on outside click or Escape.
 */

import { useBackHandler } from "../../hooks/useBackHandler";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { ContextMenuState } from "../../hooks/useContextMenu";
import { layoutSize } from "../../utils/layoutSize";

type ContextMenuProps = {
  state: ContextMenuState;
  onClose: () => void;
  /**
   * The button that toggles this menu. A press on it is not "outside": closing on its mousedown let
   * the click that follows open the menu again, so a second tap never closed it.
   */
  trigger?: HTMLElement | null;
};

function ContextMenu({ state, onClose, trigger }: ContextMenuProps) {
  useBackHandler(onClose, state.isOpen);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Escape
  useEffect(() => {
    if (!state.isOpen) return;

    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (trigger?.contains(target)) return;
      if (menuRef.current && !menuRef.current.contains(target)) {
        onClose();
      }
    }

    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }

    // Wait one frame so the right-click event itself isn't caught as "click outside". Cancelled on
    // cleanup: a menu closed within that frame would otherwise leave both listeners behind for good.
    const frame = requestAnimationFrame(() => {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleEscape);
    });

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [state.isOpen, onClose, trigger]);

  // Clamp position to viewport
  useEffect(() => {
    if (!state.isOpen || !menuRef.current) return;

    const menu = menuRef.current;
    const rect = layoutSize(menu); // not getBoundingClientRect: the open animation scales it
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    // Anchored: x/y is the button's bottom-right, so hang the menu leftwards from it.
    let adjustedX = state.anchored ? state.x - rect.width : state.x;
    let adjustedY = state.y;

    if (adjustedX + rect.width > viewportW - 8) {
      adjustedX = viewportW - rect.width - 8;
    }
    if (adjustedX < 8) adjustedX = 8;

    // Shift up if overflowing bottom
    if (adjustedY + rect.height > viewportH - 8) {
      adjustedY = viewportH - rect.height - 8;
    }

    if (state.anchored) {
      // The mobile stylesheet pins .ctx-menu to the bottom of the screen with !important —
      // right for a long-press menu, wrong for a dropdown. Only an inline !important outranks it.
      menu.style.setProperty("left", `${adjustedX}px`, "important");
      menu.style.setProperty("top", `${adjustedY}px`, "important");
      menu.style.setProperty("right", "auto", "important");
      menu.style.setProperty("bottom", "auto", "important");
    } else {
      menu.style.left = `${adjustedX}px`;
      menu.style.top = `${adjustedY}px`;
    }
  }, [state.isOpen, state.x, state.y, state.anchored]);

  if (!state.isOpen) return null;

  return createPortal(
    <div
      ref={menuRef}
      className={`ctx-menu${state.anchored ? " ctx-menu-anchored" : ""}`}
      style={{ left: state.x, top: state.y }}
    >
      {state.items.map((item, i) => (
        <div key={i}>
          {item.separator && <div className="ctx-separator" />}
          <button
            className={`ctx-item${item.danger ? " ctx-danger" : ""}${item.disabled ? " ctx-disabled" : ""}`}
            onClick={() => {
              if (!item.disabled) {
                item.onClick();
                onClose();
              }
            }}
            disabled={item.disabled}
            data-tour={item.tour}
          >
            {item.label}
          </button>
        </div>
      ))}
    </div>,
    document.body
  );
}

export default ContextMenu;
