/** AddPictures — the button for new pictures: files on a computer, the gallery or the camera on a phone. */

import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { useUIStore } from "../../stores/uiStore";
import { PictureIcon } from "./StickerIcons";
import type { OpenMenu } from "./StickersModal";

type AddPicturesProps = { disabled: boolean; onAdd: (files: File[]) => void; openMenu: OpenMenu };

function AddPictures({ disabled, onAdd, openMenu }: AddPicturesProps) {
  const { t } = useTranslation("chat");
  const isPhone = useUIStore((s) => s.singleConversation);
  const files = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const label = t("stickerAddPictures");

  function handlePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length > 0) onAdd(picked);
  }

  function handlePress(e: React.MouseEvent) {
    if (!isPhone) return files.current?.click();
    openMenu(e, [
      { label: t("attachGallery"), onClick: () => files.current?.click() },
      { label: t("attachCamera"), onClick: () => camera.current?.click() },
    ], label);
  }

  return (
    <>
      <button type="button" className="sticker-action" disabled={disabled} onClick={handlePress}><PictureIcon />{label}</button>
      <input ref={files} type="file" accept="image/*" multiple hidden aria-label={label} onChange={handlePicked} />
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden aria-label={t("attachCamera")} onChange={handlePicked} />
    </>
  );
}

export default AddPictures;
