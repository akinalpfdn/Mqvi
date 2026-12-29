import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

type MarkBarProps = {
  /** The ids that can be marked, and those that are. */
  ids: string[];
  chosen: string[];
  onMark: (marked: ReadonlySet<string>) => void;
  /** What can be done with the marked ones. */
  children: ReactNode;
};

/** Stays at the bottom while stickers are marked: how many, all or none, and what to do with them. */
export default function MarkBar({ ids, chosen, onMark, children }: MarkBarProps) {
  const { t } = useTranslation("chat");
  const isAll = chosen.length === ids.length;
  return (
    <div className="sticker-bar">
      <p role="status">{t("stickerImportMarked", { count: chosen.length })}</p>
      <button type="button" className="sticker-pack-edit" onClick={() => onMark(new Set(isAll ? [] : ids))}>
        {t(isAll ? "stickerImportClear" : "stickerImportMarkAll")}
      </button>
      {children}
    </div>
  );
}
