import { useEffect, useEffectEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { acceptKeyboardPictures, onKeyboardPicture } from "../../native/keyboardPictures";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { encodeSticker, isSeeThrough, readPicture } from "../../utils/stickerImage";
import type { Sticker, StickerLibrary } from "../../types";

/** The sticker a keyboard's picture makes, or null for one that is a photo or a GIF and belongs among the files. */
async function stickerPicture(file: File, limits: StickerLibrary["limits"]): Promise<Blob | null> {
  // What is cut out is a sticker; what fills its frame is not.
  if (!await isSeeThrough(file)) return null;
  const picture = await readPicture(file, limits);
  if ("refused" in picture) return null;
  return "still" in picture ? encodeSticker(picture, limits) : picture.moving;
}

/**
 * Takes the pictures a phone's keyboard inserts while the message field has the focus. A sticker goes out at once, as from
 * the picker; anything else joins the files of the message.
 */
export function useKeyboardPictures(field: RefObject<HTMLTextAreaElement | null>, { onSticker, onFile }: {
  /** Absent where the conversation takes no stickers. */
  onSticker?: (sticker: Sticker) => void;
  onFile: (file: File) => void;
}) {
  const { t } = useTranslation("chat");
  const fail = (key: string) => useToastStore.getState().addToast("error", t(key));

  const take = useEffectEvent(async (file: File | null) => {
    if (!file) return fail("keyboardPictureFailed");
    const send = onSticker;
    if (!send) return onFile(file);
    const { loaded, uploadToSend } = useStickerStore.getState();
    const library = await loaded();
    const picture = library && await stickerPicture(file, library.limits).catch(() => null);
    if (!picture) return onFile(file);
    const sticker = await uploadToSend(picture);
    if (typeof sticker === "string") fail(sticker);
    else send(sticker);
  });

  useEffect(() => onKeyboardPicture((file) => void take(file)), []);

  useEffect(() => {
    // On the document: the field comes and goes with the right to write here.
    const start = (e: FocusEvent) => { if (e.target === field.current) acceptKeyboardPictures(true); };
    const end = (e: FocusEvent) => { if (e.target === field.current) acceptKeyboardPictures(false); };
    if (field.current && document.activeElement === field.current) acceptKeyboardPictures(true);
    document.addEventListener("focusin", start);
    document.addEventListener("focusout", end);
    return () => {
      document.removeEventListener("focusin", start);
      document.removeEventListener("focusout", end);
      acceptKeyboardPictures(false);
    };
  }, [field]);
}
