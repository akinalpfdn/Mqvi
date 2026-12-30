/** usePictures — where pictures come from: on phones the gallery, the app's own camera or a file, elsewhere the file dialog. */

import { useEffect, useRef, useState, type ChangeEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import BusyScreen from "../components/photo/BusyScreen";
import { finishMedia, NotFinished } from "../components/photo/finishItems";
import ContextMenu from "../components/shared/ContextMenu";
import PhoneActionSheet from "../components/shared/PhoneActionSheet";
import { hasShotCamera } from "../native/shotCamera";
import { discardVideos, isPhoneVideo, type Media } from "../native/videoEdit";
import { useToastStore } from "../stores/toastStore";
import { useUIStore } from "../stores/uiStore";
import { MAX_FILE_SIZE } from "../utils/constants";
import { canShrink, pickLimit, tooLargeNotices } from "../utils/fileLimits";
import { partitionFiles } from "../utils/fileValidation";
import { supportsNativePicker, type PickKind } from "../utils/nativePicker";
import { useBackHandler } from "./useBackHandler";
import { useContextMenu } from "./useContextMenu";
import { useFileRejectionNotice } from "./useFileRejectionNotice";
import { useNativePick } from "./useNativePick";
import { useShot } from "./useShot";
import "../components/camera/shot.css";
import "../components/photo/photo.css";

type Options = {
  /** What the button that opens this says. */
  label: string;
  /** As an input's `accept`: types, or `image/*`. */
  accept: string;
  maxFiles?: number;
  maxBytes?: number;
  onFiles: (files: File[]) => void;
};

const takes = (accept: string, type: string) =>
  accept.split(",").some((one) => (one.endsWith("/*") ? type.startsWith(one.slice(0, -1)) : type === one));
/** A photo in a phone's own format becomes one that is taken. */
const mayBecome = (accept: string, one: Media) => takes(accept, isPhoneVideo(one) ? one.mimeType : one.type) || (one instanceof File && canShrink(one.type));

/** `sources` goes beside the button that calls `open`. */
export function usePictures({ label, accept, maxFiles = 1, maxBytes = MAX_FILE_SIZE, onFiles }: Options): {
  open: (e: MouseEvent<HTMLElement>) => void;
  sources: ReactNode;
} {
  const { t } = useTranslation("chat");
  const isPhone = useUIStore((s) => s.singleConversation);
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const pickNative = useNativePick();
  const { menuState, openMenuAt, closeMenu } = useContextMenu();
  const input = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const openCamera = useShot();
  const isBusy = useRef(false);
  /** The work on what was brought last. */
  const running = useRef<Promise<void>>(Promise.resolve());
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
      stopper.current?.abort();
    };
  }, []);
  const stopper = useRef<AbortController | null>(null);
  /** From 0 to 1 while a video is made ready. */
  const [part, setPart] = useState<number | null>(null);
  const takesVideos = accept.includes("video/");
  const isWanted = (one: Media) => mayBecome(accept, one);
  function stop() {
    stopper.current?.abort();
  }
  useBackHandler(stop, part !== null);

  function take(bring: () => Promise<Media[]>) {
    if (!isBusy.current) running.current = make(bring);
  }

  async function make(bring: () => Promise<Media[]>) {
    isBusy.current = true;
    try {
      const brought = await bring();
      // The dialog that wanted them was closed.
      if (isGone.current) return discardVideos(brought);
      const media = brought.filter(isWanted);
      discardVideos(brought.filter((one) => !isWanted(one)));
      notifyRejected(brought.filter((one) => !isWanted(one)), { reason: "type" });
      if (!media.length) return;
      const { signal } = (stopper.current = new AbortController());
      const onPart = media.some(isPhoneVideo) ? setPart : () => {};
      onPart(0);
      const { files, failed } = await finishMedia(media, { maxBytes, onPart, signal });
      for (const says of failed) addToast("error", t(says));
      const { accepted, rejected } = partitionFiles(files, (file) => takes(accept, file.type));
      notifyRejected(rejected, { reason: "type" });
      if (accepted.length) onFiles(accepted);
    } catch (err) {
      const says = err instanceof NotFinished ? err.says : "photoFailed";
      if (says) addToast("error", t(says));
    } finally {
      isBusy.current = false;
      setPart(null);
    }
  }

  const pick = (kind: PickKind) => () => pickNative(kind, maxFiles, { maxBytes }, true);

  async function shoot(): Promise<Media[]> {
    const { files, system } = await openCamera({ maxFiles, maxBytes, photosOnly: !takesVideos });
    // The app's own camera does not open: the phone's, which only the page itself can ask for.
    if (system) cameraInput.current?.click();
    return files;
  }

  function open(e: MouseEvent<HTMLElement>) {
    const hasPicker = supportsNativePicker();
    if (!hasPicker && !isPhone) return input.current?.click();
    openMenuAt(e, [
      { label: t("attachGallery"), onClick: () => (hasPicker ? take(pick(takesVideos ? "media" : "images")) : input.current?.click()) },
      { label: t("attachCamera"), onClick: () => (hasShotCamera() ? take(shoot) : cameraInput.current?.click()) },
      ...(hasPicker ? [{ label: t("attachFiles"), onClick: () => take(pick("files")) }] : []),
    ]);
  }

  /** As the phone's picker does: what is too large and cannot be made smaller is refused by its name. */
  async function admit(files: File[]): Promise<File[]> {
    const limitOf = (file: File) => pickLimit(file.type, { maxBytes }, true);
    const isTooLarge = (file: File) => file.size > limitOf(file).maxBytes;
    const refused = files.filter((file) => isWanted(file) && isTooLarge(file)).map((file) => ({ name: file.name, limit: limitOf(file) }));
    for (const { files: same, rejection } of tooLargeNotices(refused)) notifyRejected(same, rejection);
    return files.filter((file) => !isWanted(file) || !isTooLarge(file));
  }

  /** A phone's pictures are made ready whichever way they come; a computer's dialog hands on files as they are. */
  async function handleInput(e: ChangeEvent<HTMLInputElement>, isPrepared: boolean) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    if (!isPrepared) return onFiles(files);
    // They are chosen already, so they wait instead of being passed over.
    while (isBusy.current) await running.current;
    take(() => admit(files));
  }

  const sources = (
    <>
      <input ref={input} type="file" accept={accept} multiple={maxFiles > 1} hidden aria-label={label} onChange={(e) => void handleInput(e, isPhone)} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden aria-label={t("attachCamera")} onChange={(e) => void handleInput(e, true)} />
      {isPhone
        ? menuState.isOpen && <PhoneActionSheet title={label} items={menuState.items} onClose={closeMenu} />
        : <ContextMenu state={menuState} onClose={closeMenu} />}
      {part !== null && createPortal(
        <div className="photo-busy-over">
          <BusyScreen part={part} onStop={stop} />
        </div>, document.body)}
    </>
  );
  return { open, sources };
}
