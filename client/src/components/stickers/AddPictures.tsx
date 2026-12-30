/** AddPictures — the button for new pictures: files on a computer, the gallery, the camera or files on a phone. */

import { useTranslation } from "react-i18next";
import { usePictures } from "../../hooks/usePictures";
import { PictureIcon } from "./StickerIcons";

type AddPicturesProps = {
  /** How many more stickers can be saved. */
  room: number;
  onAdd: (files: File[]) => void;
};

function AddPictures({ room, onAdd }: AddPicturesProps) {
  const { t } = useTranslation("chat");
  const label = t("stickerAddPictures");
  const { open, sources } = usePictures({ label, accept: "image/*", maxFiles: Math.max(1, room), onFiles: onAdd });

  return (
    <>
      <button type="button" className="sticker-action" disabled={room <= 0} onClick={open}><PictureIcon />{label}</button>
      {sources}
    </>
  );
}

export default AddPictures;
