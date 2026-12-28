/** StickerPicker — the user's stickers under tabs: the ones used last, then each pack. */

import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLongPress } from "../../hooks/useLongPress";
import { findSticker, useStickerStore } from "../../stores/stickerStore";
import type { Sticker, StickerPack } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import PickerFrame from "../shared/PickerFrame";
import HeldSticker from "./HeldSticker";
import StickerPicture from "./StickerPicture";
import "./stickers.css";

const RECENT = "recent";

type StickerPickerProps = {
  /** In the phone's composer drawer: it stays open after a send, and a long press offers more. */
  docked?: boolean;
  onSelect: (sticker: Sticker) => void;
  /** Opens the pack editor: on a pack, or on a new one. */
  onManage: (packId: string | null) => void;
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
  const recent = library.recent.flatMap((stickerId) => findSticker(library, stickerId)?.sticker ?? []);
  const tabs = [RECENT, ...packs.map((pack) => pack.id)];
  const first = recent.length > 0 || packs.length === 0 ? RECENT : packs[0].id;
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
            const own = packs[index - 1];
            const label = own?.name ?? t("stickersRecent");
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
                {own ? <PackIcon pack={own} /> : (
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                )}
              </button>
            );
          })}
        </div>
        <button type="button" className="sticker-tab" title={t("stickerNewPack")} aria-label={t("stickerNewPack")}
          onClick={() => onManage(null)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </button>
      </div>

      <div className="gif-picker-body sticker-picker-body" id={id + "panel"} role="tabpanel" aria-labelledby={id + tab} key={tab}>
        {pack && (
          <div className="sticker-pack-line">
            <span lang="" dir="auto">{pack.name}</span>
            <button type="button" className="sticker-pack-edit" onClick={() => onManage(pack.id)}>{t("stickerEditPack")}</button>
          </div>
        )}
        <Stickers stickers={pack ? pack.stickers : recent} onHold={docked ? setHeld : undefined}
          onSelect={(sticker) => { onSelect(sticker); if (!docked) onClose(); }}
          empty={pack ? (
            <button type="button" className="settings-btn" onClick={() => onManage(pack.id)}>{t("stickerAddPictures")}</button>
          ) : packs.length > 0 ? <p>{t("stickersRecentEmpty")}</p> : <>
            <p>{t("stickersEmpty")}</p>
            <button type="button" className="settings-btn" onClick={() => onManage(null)}>{t("stickerNewPack")}</button>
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
      {stickers.map((sticker, index) => (
        <StickerCell key={sticker.id} sticker={sticker} label={t("stickerNumber", { number: index + 1 })} onSelect={onSelect} onHold={onHold} />
      ))}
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

/** A pack is known by its first sticker; an empty one by its first letter. */
export function PackIcon({ pack }: { pack: StickerPack }) {
  const cover = pack.stickers[0];
  return cover ? <StickerPicture sticker={cover} label="" /> : <span lang="" aria-hidden="true">{Array.from(pack.name)[0]}</span>;
}

export default StickerPicker;
