/** What was taken or picked, before it is sent: cropped, drawn and written on, with stickers and a caption. */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useConfirm } from "../../hooks/useConfirm";
import { useToastStore } from "../../stores/toastStore";
import { apply, cropView, invert, turnOf, type Item, type Label, type Look } from "../../utils/photoEdit";
import { emojiStamp, stickerStamp, type StampPicture } from "../../utils/photoStamps";
import LoadingIndicator from "../shared/LoadingIndicator";
import StickersModal from "../stickers/StickersModal";
import CaptionField, { type Caption } from "./CaptionField";
import CropTool from "./CropTool";
import DrawPanel from "./DrawPanel";
import FileVideo from "./FileVideo";
import PhotoStage, { type Brush } from "./PhotoStage";
import PhotoStrip from "./PhotoStrip";
import PhotoTop, { type PhotoTool } from "./PhotoTop";
import StampDrawer from "./StampDrawer";
import TextTool, { type Written } from "./TextTool";
import { useBoxSize } from "./useBoxSize";
import { usePhotoItems, type PhotoItem } from "./usePhotoItems";
import "../camera/shot.css";
import "./photo.css";


type Props = {
  files: File[];
  /** How many files the message takes, and how large each may be. */
  maxFiles: number;
  maxBytes: number;
  caption: Caption;
  hasStickers: boolean;
  /** Who gets them. */
  recipient: string;
  /** Opens the camera screen, which has the gallery too, for more beside the `held` ones. `openInput` where the page has to ask by itself. */
  onCamera: (held: number, add: (files: File[]) => void, openInput: () => void) => void;
  /** Which of the files the message still takes. */
  onAdmit: (files: File[], held: number) => File[];
  onClose: () => void;
  /** Takes the finished files; the editor is gone after it. */
  onSend: (files: File[]) => void;
};

type PlacedKey = "id" | "x" | "y" | "scale" | "turn";
type Unplaced = Item extends infer One ? One extends Item ? Omit<One, PlacedKey> : never : never;

const FIRST_BRUSH: Brush = { tool: "pen", color: "#ff3b30", width: 8 };
const FIRST_TEXT: Written = { text: "", color: "#ffffff", backdrop: "none", align: "center", size: 32 };
/** Part of the photo's width that a line of text and a new sticker take. */
const TEXT_WIDTH = 0.82;
const STAMP_WIDTH = 0.36;

export default function PhotoEditor({ files, maxFiles, maxBytes, caption, hasStickers, recipient, onCamera, onAdmit, onClose, onSend }: Props) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const addToast = useToastStore((s) => s.addToast);
  const photos = usePhotoItems(files);
  const { items, current, source } = photos;
  const [tool, setTool] = useState<PhotoTool | null>(null);
  const [brush, setBrush] = useState(FIRST_BRUSH);
  /** The text in the field: a new one, or one from the photo. */
  const [writing, setWriting] = useState<{ label: Label | null; first: Written } | null>(null);
  /** How the last text looked, for the next. */
  const [style, setStyle] = useState(FIRST_TEXT);
  const [stickerPlace, setStickerPlace] = useState<string | null>(null);
  const [isHandsOn, setIsHandsOn] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const room = useBoxSize(box);
  const nextItemId = useRef(1);
  const screen = useRef<HTMLElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  useEffect(() => screen.current?.focus({ preventScroll: true }), []);

  const edit = current?.history?.now;
  const size = current?.size;
  const crop = edit?.look.crop;
  const scale = room && crop ? Math.min(room.width / crop.width, room.height / crop.height) : 0;
  const canEdit = !!(edit && size && source);

  async function leave() {
    if (isSending) return;
    if (await confirm({ message: t("photoLeave"), confirmLabel: t("photoLeaveYes"), danger: true })) onClose();
  }
  const step = () => (tool ? setTool(null) : void leave());
  useBackHandler(step);

  /** Puts something in the middle of what is seen, upright there. */
  function put(photo: PhotoItem, make: (look: Look) => Unplaced) {
    const { id: photoId, size: whole } = photo;
    if (!whole) return;
    const id = nextItemId.current++;
    photos.edit(photoId, (now) => {
      const { look } = now;
      const { x, y } = apply(invert(cropView(look, whole, 1)), { x: look.crop.width / 2, y: look.crop.height / 2 });
      return { ...now, items: [...now.items, { ...make(look), id, x, y, scale: 1, turn: -turnOf(look) }] };
    });
  }

  function stamp(photo: PhotoItem, { picture, width, height }: StampPicture) {
    put(photo, ({ crop: seen }) => {
      const by = (Math.min(seen.width, seen.height) * STAMP_WIDTH) / Math.max(width, height);
      return { kind: "stamp", picture, width: width * by, height: height * by };
    });
  }

  function openText(label: Label | null) {
    if (!label) return setWriting({ label, first: { ...style, text: "" } });
    const { text, color, backdrop, align } = label;
    setWriting({ label, first: { text, color, backdrop, align, size: Math.max(1, Math.round(label.size * label.scale * scale)) } });
  }

  function write({ size: shown, ...written }: Written) {
    setWriting(null);
    if (!writing || !current || !scale) return;
    const { label, first } = writing;
    setStyle({ ...written, text: "", size: label ? style.size : shown });
    const isEmpty = !written.text.trim();
    if (!label) {
      if (!isEmpty) put(current, ({ crop: seen }) => ({ kind: "text", ...written, size: shown / scale, wrap: seen.width * TEXT_WIDTH }));
      return;
    }
    const isSame = shown === first.size && (Object.keys(written) as (keyof typeof written)[]).every((key) => written[key] === label[key]);
    if (isSame) return;
    photos.edit(current.id, (now) => {
      const others = now.items.filter((item) => item.id !== label.id);
      return { ...now, items: isEmpty ? others : [...others, { ...label, ...written, size: (label.size * shown) / first.size }] };
    });
  }

  function openTool(next: PhotoTool) {
    if (next === "text") openText(null);
    else setTool(next);
  }

  async function send() {
    if (isSending) return;
    setIsSending(true);
    const finished = await photos.finish(maxBytes);
    if (finished) return onSend(finished);
    setIsSending(false);
    addToast("error", t("photoFailed"));
  }

  const add = (more: File[]) => photos.add(onAdmit(more.filter((file) => /^(image|video)\//.test(file.type)), items.length));
  function addMore() {
    // Its sound would be in what is recorded next.
    screen.current?.querySelector<HTMLVideoElement>("video[controls]")?.pause();
    onCamera(items.length, add, () => cameraInput.current?.click());
  }
  const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    add(Array.from(e.target.files ?? []));
    e.target.value = "";
  };

  return createPortal(
    <section ref={screen} tabIndex={-1} className="photo-screen" role="dialog" aria-modal="true" aria-label={t("photoEditor")} data-hands-on={isHandsOn} inert={isSending}
      onKeyDown={(e) => {
        // A window opened from here is no part of this one, though its keys come by.
        if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
        step();
      }}>
      {tool === "crop" && canEdit ? (
        <CropTool source={source} size={size} edit={edit} onCancel={() => setTool(null)}
          onDone={(next) => { photos.edit(current.id, () => next); setTool(null); }} />
      ) : canEdit ? (
        <PhotoStage key={current.id} ref={setBox} scale={scale} source={source} size={size} edit={edit} brush={tool === "draw" ? brush : null}
          hiddenId={writing?.label?.id ?? null} onCommit={(next) => photos.edit(current.id, () => next)} onEditText={openText} onHandsOn={setIsHandsOn} />
      ) : (
        <div className="photo-stage">
          {current?.isVideo ? <FileVideo key={current.id} file={current.file} />
            : current?.isClosed ? <p>{t("photoClosed")}</p> : <LoadingIndicator />}
        </div>
      )}

      {tool !== "crop" && !writing && (
        <PhotoTop onLeave={() => void leave()} isDrawing={tool === "draw"} onTool={canEdit ? openTool : undefined}
          onUndo={current?.history?.past.length ? () => photos.undo(current.id) : undefined} onRedo={current?.history?.future.length ? () => photos.redo(current.id) : undefined} />
      )}
      {tool === "draw" && <DrawPanel brush={brush} onChange={setBrush} onDone={() => setTool(null)} />}
      {!tool && !writing && (
        <footer className="photo-foot">
          <PhotoStrip items={items} currentId={current?.id ?? -1} onSelect={photos.select} onRemove={photos.remove} />
          <CaptionField caption={caption} onAdd={items.length < maxFiles ? addMore : undefined} />
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={handleInput} />
          <div className="photo-send-row">
            <span className="photo-recipient" lang="" dir="auto">{recipient}</span>
            <button type="button" className="photo-send" aria-label={t("sendMessage")} title={t("sendMessage")} aria-busy={isSending}
              onPointerDown={(e) => e.preventDefault()} onClick={() => void send()}>
              {isSending ? <LoadingIndicator decorative /> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7" /></svg>}
            </button>
          </div>
        </footer>
      )}
      {tool === "stamps" && current && (
        <StampDrawer onClose={() => setTool(null)} onManageStickers={(at) => { setTool(null); setStickerPlace(at); }}
          onEmoji={(emoji) => { setTool(null); stamp(current, emojiStamp(emoji)); }}
          onSticker={hasStickers ? (sticker) => {
            setTool(null);
            stickerStamp(sticker).then((picture) => stamp(current, picture)).catch((err) => {
              console.error("[photoEditor] a sticker could not be read:", err);
              addToast("error", t("photoStickerFailed"));
            });
          } : undefined} />
      )}
      {writing && <TextTool first={writing.first} onDone={write} />}
      {stickerPlace && <StickersModal place={stickerPlace} onClose={() => setStickerPlace(null)} />}
    </section>,
    document.body,
  );
}
