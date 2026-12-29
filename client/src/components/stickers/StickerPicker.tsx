/** StickerPicker — the user's stickers under tabs: the ones used last, everything saved, then each pack. */

import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLongPress } from "../../hooks/useLongPress";
import { findSticker, stickersOf, useStickerStore } from "../../stores/stickerStore";
import type { Sticker } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import PickerFrame from "../shared/PickerFrame";
import Growing from "./Growing";
import HeldSticker from "./HeldSticker";
import { PackIcon, PlusIcon, RecentIcon, SavedIcon } from "./StickerIcons";
import { EDIT_SAVED, SAVED } from "./stickerPlaces";
import StickerPicture from "./StickerPicture";
import "./stickers.css";

const RECENT = "recent";

type StickerPickerProps = {
  /** In the phone's composer drawer: it stays open after a send, and a long press offers more. */
  docked?: boolean;
  onSelect: (sticker: Sticker) => void;
  /** Opens the window: SAVED to add, EDIT_SAVED to group or delete, or a pack. */
  onManage: (place: string) => void;
  onClose: () => void;
};

function StickerPicker({ docked = false, onSelect, onManage, onClose }: StickerPickerProps) {
  const { t } = useTranslation("chat");
  const id = useId();
  const library = useStickerStore((s) => s.library);
  const loadFailed = useStickerStore((s) => s.loadFailed);
  const load = useStickerStore((s) => s.load);
  const [picked, setPicked] = useState<string | null>(null);
  const [held, setHeld] = useState<Sticker | null>(null);
  useEffect(() => load(), [load]);

  if (!library) {
    return (
      <PickerFrame docked={docked} onClose={onClose}>
        <div className="gif-picker-body sticker-picker-body">
          <div className="gif-picker-empty">
            {loadFailed
              ? <button type="button" className="settings-btn settings-btn-secondary" onClick={load}>{t("stickersRetry")}</button>
              : <LoadingIndicator />}
          </div>
        </div>
      </PickerFrame>
    );
  }

  const { packs } = library;
  const recent = stickersOf(library, library.recent);
  const tabs = [RECENT, SAVED, ...packs.map((pack) => pack.id)];
  const first = recent.length > 0 ? RECENT : SAVED;
  const tab = picked && tabs.includes(picked) ? picked : first;
  const pack = packs.find((p) => p.id === tab);

  function handleTabKey(e: React.KeyboardEvent, index: number) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
      : (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    setPicked(tabs[next]);
    document.getElementById(id + tabs[next])?.focus();
  }

  return (
    <PickerFrame docked={docked} onClose={onClose}>
      <div className="sticker-tabs">
        <div className="sticker-tab-row" role="tablist" aria-label={t("stickers")}>
          {tabs.map((name, index) => {
            const own = packs.find((p) => p.id === name);
            const label = own?.name ?? t(name === SAVED ? "stickersSaved" : "stickersRecent");
            return (
              <button
                type="button"
                key={name}
                id={id + name}
                className="sticker-tab"
                role="tab"
                aria-label={label}
                aria-controls={id + "panel"}
                aria-selected={tab === name}
                tabIndex={tab === name ? 0 : -1}
                title={label}
                onClick={(e) => {
                  setPicked(name);
                  e.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "smooth" });
                }}
                onKeyDown={(e) => handleTabKey(e, index)}
              >
                {own ? <PackIcon pack={own} cover={findSticker(library, own.sticker_ids[0])} /> : name === SAVED ? <SavedIcon /> : <RecentIcon />}
              </button>
            );
          })}
        </div>
        <button type="button" className="sticker-tab" title={t("stickerAdd")} aria-label={t("stickerAdd")}
          onClick={() => onManage(SAVED)}>
          <PlusIcon />
        </button>
      </div>

      <div className="gif-picker-body sticker-picker-body" id={id + "panel"} role="tabpanel" aria-labelledby={id + tab} key={tab}>
        {tab !== RECENT && (
          <div className="sticker-pack-line">
            {pack ? <span lang="" dir="auto">{pack.name}</span> : <span>{t("stickersSaved")}</span>}
            {(pack || library.stickers.length > 0) && (
              <button type="button" className="sticker-pack-edit" onClick={() => onManage(pack ? pack.id : EDIT_SAVED)}>{t("stickerEditPack")}</button>
            )}
          </div>
        )}
        <Stickers stickers={pack ? stickersOf(library, pack.sticker_ids) : tab === SAVED ? library.stickers : recent} onHold={docked ? setHeld : undefined}
          onSelect={(sticker) => { onSelect(sticker); if (!docked) onClose(); }}
          empty={tab === RECENT ? <p>{t("stickersRecentEmpty")}</p> : <>
            <p>{t(pack ? "stickerPackEmpty" : "stickersEmpty")}</p>
            <button type="button" className="settings-btn" onClick={() => onManage(tab)}>{t("stickerAdd")}</button>
          </>} />
      </div>
      {held && <HeldSticker sticker={held} packId={pack?.id} onClose={() => setHeld(null)} />}
    </PickerFrame>
  );
}

function Stickers({ stickers, onSelect, onHold, empty }: {
  stickers: Sticker[]; onSelect: (sticker: Sticker) => void; onHold?: (sticker: Sticker) => void; empty: React.ReactNode;
}) {
  const { t } = useTranslation("chat");
  if (stickers.length === 0) return <div className="gif-picker-empty sticker-empty">{empty}</div>;
  return (
    <div className="sticker-grid">
      <Growing items={stickers}>
        {(sticker, index) => (
          <StickerCell key={sticker.id} sticker={sticker} label={t("stickerNumber", { number: index + 1 })} onSelect={onSelect} onHold={onHold} />
        )}
      </Growing>
    </div>
  );
}

function StickerCell({ sticker, label, onSelect, onHold }: {
  sticker: Sticker; label: string; onSelect: (sticker: Sticker) => void; onHold?: (sticker: Sticker) => void;
}) {
  const press = useLongPress(useCallback(() => onHold?.(sticker), [onHold, sticker]));
  return (
    <button type="button" className="sticker-cell" aria-label={label} onClick={() => onSelect(sticker)} {...(onHold ? press : {})}>
      <StickerPicture sticker={sticker} label="" />
    </button>
  );
}

export default StickerPicker;
