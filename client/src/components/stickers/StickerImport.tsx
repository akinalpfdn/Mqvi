/** StickerImport — brings stickers in many at once: found on an Android phone, or files the user has. */

import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { canFindStickers } from "../../native/stickerFinder";
import type { StickerLibrary, StickerPack } from "../../types";
import LoadingIndicator from "../shared/LoadingIndicator";
import Growing from "./Growing";
import { useNearView } from "./useNearView";
import { useStickerImport, type ImportItem, type ImportResult, type ItemState } from "./useStickerImport";
import "./stickers.css";

type StickerImportProps = {
  library: StickerLibrary;
  /** The pack they go into as well, if any. */
  pack: StickerPack | undefined;
  /** Hands over what takes dropped and pasted files. */
  takeFiles: (take: ((files: File[]) => void) | null) => void;
};

function StickerImport({ library, pack, takeFiles }: StickerImportProps) {
  const { t } = useTranslation("chat");
  const found = useStickerImport(library);
  const { folder, items, marked, progress, result, addFiles } = found;
  const input = useRef<HTMLInputElement>(null);
  const isFinder = canFindStickers();
  const isBusy = !!progress;

  const take = useRef(addFiles);
  useEffect(() => { take.current = addFiles; });
  useEffect(() => {
    takeFiles((files) => take.current(files));
    return () => takeFiles(null);
  }, [takeFiles]);

  const room = library.limits.max_per_user - library.stickers.length;
  const obstacle = marked.size > room ? t("stickerImportNoRoom", { count: Math.max(0, room) })
    : found.hasStorage ? null : t("stickerQuota");

  return (
    <div className="sticker-import">
      {isFinder && folder === "none" && (
        <div className="sticker-import-intro">
          <p>{t("stickerFindIntro")}</p>
          <ol className="sticker-import-steps">
            <li>{t("stickerFindStepUse")}</li>
            <li>{t("stickerFindStepAllow")}</li>
          </ol>
          <button type="button" className="settings-btn" onClick={() => void found.choose()}>{t("stickerFindStart")}</button>
        </div>
      )}
      {isFinder && folder === "failed" && (
        <div className="sticker-import-intro">
          <p role="alert">{t("stickerFindFailed")}</p>
          <button type="button" className="settings-btn" onClick={() => void found.search()}>{t("stickerCutAutoRetry")}</button>
          <button type="button" className="settings-btn settings-btn-secondary" onClick={() => void found.choose()}>{t("stickerFindAgain")}</button>
        </div>
      )}
      <div className="sticker-tools">
        <button type="button" className="settings-btn settings-btn-secondary" disabled={isBusy} onClick={() => input.current?.click()}>
          {t("stickerImportFiles")}
        </button>
        {isFinder && folder === "found" && (
          <button type="button" className="sticker-pack-edit" disabled={isBusy} onClick={() => void found.forget()}>{t("stickerFindForget")}</button>
        )}
        <input ref={input} type="file" accept="image/*" multiple hidden aria-label={t("stickerImportFiles")} onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          addFiles(files);
        }} />
      </div>

      {folder === "searching" && <div className="sticker-import-intro"><LoadingIndicator /><p>{t("stickerFinding")}</p></div>}
      {folder === "found" && items.length === 0 && (
        <div className="sticker-import-intro">
          <p>{t("stickerFindNothing")}</p>
          <button type="button" className="settings-btn" onClick={() => void found.choose()}>{t("stickerFindAgain")}</button>
        </div>
      )}
      {items.length > 0 && !progress && (
        <div className="sticker-tools">
          <span>{t("stickerImportFound", { count: items.length })}</span>
          <button type="button" className="sticker-pack-edit" disabled={room <= 0} onClick={() => found.markAll(room)}>{t("stickerImportMarkAll")}</button>
        </div>
      )}
      {items.length > 0 && (
        <div className="sticker-grid sticker-import-grid" role="group" aria-label={t("stickers")}>
          <Growing items={items}>
            {(item, index) => (
              <ImportCell key={item.id} item={item} label={t("stickerNumber", { number: index + 1 })} state={found.states[item.id]}
                isMarked={marked.has(item.id)} isBusy={isBusy} onLook={found.look} onToggle={found.toggle} />
            )}
          </Growing>
        </div>
      )}

      {result && <Outcome result={result} />}
      {(marked.size > 0 || progress) && (
        <div className="sticker-bar">
          {progress ? <>
            <p role="status">{t(progress.isWaiting ? "stickerImportWaiting" : "stickerImportProgress", { done: progress.done, total: progress.total })}</p>
            <progress value={progress.done} max={progress.total} aria-label={t("stickerImportProgress", { done: progress.done, total: progress.total })} />
            <button type="button" className="settings-btn settings-btn-secondary" onClick={found.stop}>{t("stickerImportStop")}</button>
          </> : <>
            <p role="status">{obstacle ?? t("stickerImportMarked", { count: marked.size })}</p>
            <button type="button" className="sticker-pack-edit" onClick={found.clear}>{t("stickerImportClear")}</button>
            <button type="button" className="settings-btn" disabled={!!obstacle} onClick={() => void found.add(pack?.id ?? null)}>
              {pack ? <span lang="" dir="auto">{t("stickerAddTo", { pack: pack.name })}</span> : t("stickerImportSave")}
            </button>
          </>}
        </div>
      )}
    </div>
  );
}

function ImportCell({ item, label, state, isMarked, isBusy, onLook, onToggle }: {
  item: ImportItem; label: string; state: ItemState | undefined; isMarked: boolean; isBusy: boolean;
  onLook: (item: ImportItem) => void; onToggle: (id: string) => void;
}) {
  const { t } = useTranslation("chat");
  const cell = useRef<HTMLButtonElement>(null);
  const isNear = useNearView(cell, true);
  useEffect(() => { if (isNear) onLook(item); }, [isNear, item, onLook]);
  const note = state === "kept" ? t("stickerImportKept") : state ? t(state.refused) : undefined;
  return (
    <button ref={cell} type="button" className="sticker-cell" aria-pressed={isMarked} aria-label={note ? `${label}. ${note}` : label} title={note}
      data-state={state === "kept" ? "kept" : state ? "refused" : undefined} disabled={isBusy || !!state} onClick={() => onToggle(item.id)}>
      <span className="sticker-picture">{isNear && <img src={item.src} alt="" draggable={false} decoding="async" />}</span>
      {(isMarked || state) && (
        <svg className="sticker-mark" viewBox="0 0 24 24" aria-hidden="true"><path d={state && state !== "kept" ? "M7 7l10 10M17 7L7 17" : "M5 13l4 4L19 7"} /></svg>
      )}
    </button>
  );
}

function Outcome({ result }: { result: ImportResult }) {
  const { t } = useTranslation("chat");
  return (
    <div className="sticker-import-result" role="status">
      {result.added > 0 && <p>{t("stickerImportAdded", { count: result.added })}</p>}
      {result.kept > 0 && <p>{t("stickerImportAlready", { count: result.kept })}</p>}
      {Object.entries(result.reasons).map(([reason, count]) => <p key={reason}>{t("stickersNotAdded", { count, reason: t(reason) })}</p>)}
    </div>
  );
}

export default StickerImport;
