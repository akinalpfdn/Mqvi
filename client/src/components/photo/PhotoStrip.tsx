import { useTranslation } from "react-i18next";
import FileVideo from "./FileVideo";
import type { PhotoItem } from "../../stores/photoSessionStore";

type Props = {
  items: PhotoItem[];
  currentId: number;
  onSelect: (id: number) => void;
  onRemove: (id: number) => void;
};

/** Goes between the pictures of one message. */
export default function PhotoStrip({ items, currentId, onSelect, onRemove }: Props) {
  const { t } = useTranslation("chat");
  if (items.length < 2) return null;
  return (
    <ul className="shot-strip photo-strip" aria-label={t("shotTaken")}>
      {items.map((item, i) => (
        <li key={item.id} data-current={item.id === currentId}>
          <button type="button" className="photo-pick" aria-pressed={item.id === currentId} aria-label={t(item.isVideo ? "photoVideoNumber" : "photoNumber", { number: i + 1 })} onClick={() => onSelect(item.id)}>
            {item.media instanceof File && item.isVideo ? <FileVideo file={item.media} isThumb /> : item.thumb && <img src={item.thumb} alt="" />}
          </button>
          {item.id === currentId && (
            <button type="button" aria-label={t("shotRemove")} title={t("shotRemove")} onClick={() => onRemove(item.id)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
