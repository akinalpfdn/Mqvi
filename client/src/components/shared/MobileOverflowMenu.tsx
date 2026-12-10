/**
 * MobileOverflowMenu — a phone header's ⋮: one button whose actions drop down under it, as in
 * WhatsApp, keeping the header to a couple of icons. Back closes the menu.
 */

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ContextMenu from "./ContextMenu";
import { useContextMenu } from "../../hooks/useContextMenu";
import { useBackHandler } from "../../hooks/useBackHandler";

export type OverflowAction = {
  key: string;
  label: string;
  /** Gets the ⋮ button's box, for anything anchored to it (the profile card). */
  onSelect: (anchor: DOMRect) => void;
};

type MobileOverflowMenuProps = {
  actions: OverflowAction[];
};

function MobileOverflowMenu({ actions }: MobileOverflowMenuProps) {
  const { t } = useTranslation("common");
  const { menuState, openMenuAt, closeMenu } = useContextMenu();
  const anchorRef = useRef<DOMRect | null>(null);
  // State, not a ref: the menu reads it while rendering.
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  useBackHandler(closeMenu, menuState.isOpen);

  return (
    <>
      <button
        ref={setButton}
        type="button"
        onClick={(e) => {
          if (menuState.isOpen) {
            closeMenu();
            return;
          }
          anchorRef.current = e.currentTarget.getBoundingClientRect();
          openMenuAt(
            e,
            actions.map((action) => ({
              label: action.label,
              onClick: () => {
                if (anchorRef.current) action.onSelect(anchorRef.current);
              },
            }))
          );
        }}
        title={t("more")}
        aria-label={t("more")}
        aria-expanded={menuState.isOpen}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="12" cy="5" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="12" cy="19" r="2" />
        </svg>
      </button>
      <ContextMenu state={menuState} onClose={closeMenu} trigger={button} />
    </>
  );
}

export default MobileOverflowMenu;
