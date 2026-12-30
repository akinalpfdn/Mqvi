/** What was taken or picked, before it is sent: cropped, drawn and written on, with stickers and a caption. */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useConfirm } from "../../hooks/useConfirm";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { isPhoneVideo, type Media } from "../../native/videoEdit";
import { usePhotoSessionStore, type PhotoItem } from "../../stores/photoSessionStore";
import { useToastStore } from "../../stores/toastStore";
import type { Sticker } from "../../types";
import { apply, cropView, invert, turnOf, withLook, type Clip, type Item, type Label, type Look } from "../../utils/photoEdit";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../../utils/constants";
import { formatBytes } from "../../utils/formatBytes";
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
import { finishItems, isTooLong as isItemTooLong, NotFinished, outcomeOf } from "./finishItems";
import StageVideo from "./StageVideo";
import TrimBar from "./TrimBar";
import BusyScreen from "./BusyScreen";
import { usePhotoItems } from "./usePhotoItems";
import "../camera/shot.css";
import "./photo.css";

export type Finished = { id: number; file: File };
/** A message whose files are still being made. It has what was written already. */
export type Unfinished = { send: (finished: Finished[]) => void; giveBack: () => void };

type Props = {
  /** Of the session in photoSessionStore: it stays when this screen goes. */
  sessionKey: string;
  /** How many files the message takes, and how large each may be. */
  maxFiles: number;
  maxBytes: number;
  caption: Caption;
  hasStickers: boolean;
  /** Who gets them. */
  recipient: string;
  /** Opens the camera screen, which has the gallery too, for more beside the `held` ones. `openInput` where the page has to ask by itself. */
  onCamera: (held: number, add: (media: Media[]) => void, openInput: () => void) => void;
  /** Which of the files the message still takes. */
  onAdmit: (media: Media[], held: number) => Media[];
  /** Begins the message. It takes the finished files with the numbers of their pictures, also when this screen is gone by then. */
  onSend: () => Unfinished;
};

type PlacedKey = "id" | "x" | "y" | "scale" | "turn";
type Unplaced = Item extends infer One ? One extends Item ? Omit<One, PlacedKey> : never : never;

const FIRST_BRUSH: Brush = { tool: "pen", color: "#ff3b30", width: 8 };
const FIRST_TEXT: Written = { text: "", color: "#ffffff", backdrop: "none", align: "center", size: 32 };
/** Part of the photo's width that a line of text and a new sticker take. */
const TEXT_WIDTH = 0.82;
const STAMP_WIDTH = 0.36;

export default function PhotoEditor({ sessionKey, maxFiles, maxBytes, caption, hasStickers, recipient, onCamera, onAdmit, onSend }: Props) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const photos = usePhotoItems(sessionKey);
  const { items, current, source, part } = photos;
  const [tool, setTool] = useState<PhotoTool | null>(null);
  const [brush, setBrush] = useState(FIRST_BRUSH);
  /** The text in the field: a new one, or one from the photo. */
  const [writing, setWriting] = useState<{ label: Label | null; first: Written } | null>(null);
  /** How the last text looked, for the next. */
  const [style, setStyle] = useState(FIRST_TEXT);
  const [stickerPlace, setStickerPlace] = useState<string | null>(null);
  const [isHandsOn, setIsHandsOn] = useState(false);
  const isSending = part !== null;
  const [isPlaying, setIsPlaying] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const playhead = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const room = useBoxSize(box);
  const screen = useRef<HTMLElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  useEffect(() => screen.current?.focus({ preventScroll: true }), []);

  const edit = current?.history?.now;
  const size = current?.size;
  const crop = edit?.look.crop;
  const scale = room && crop ? Math.min(room.width / crop.width, room.height / crop.height) : 0;
  const canEdit = !!(edit && size && source);
  const film = canEdit && isPhoneVideo(current.media) && current.facts ? { media: current.media, facts: current.facts } : null;
  const clip: Clip = edit?.clip ?? { startMs: 0, endMs: film?.facts.durationMs ?? 0, isMuted: false };
  const outcome = film && edit ? outcomeOf(film.media, film.facts, edit, maxBytes) : null;
  const plan = outcome && "plan" in outcome ? outcome.plan : null;
  const isTooLong = !!outcome && "plan" in outcome && !outcome.plan;

  function stop() {
    usePhotoSessionStore.getState().sessions[sessionKey]?.stopper?.abort();
  }

  async function leave() {
    if (isSending) return stop();
    if (await confirm({ message: t("photoLeave"), confirmLabel: t("photoLeaveYes"), danger: true })) usePhotoSessionStore.getState().close(sessionKey);
  }
  const step = () => (tool ? setTool(null) : void leave());
  useBackHandler(step);

  function setClip(next: Clip) {
    if (!film) return;
    const isWhole = !next.isMuted && next.startMs <= 0 && next.endMs >= film.facts.durationMs;
    photos.edit(current.id, (now) => ({ ...now, clip: isWhole ? null : next }));
  }

  function showTime(ms: number) {
    if (film) playhead.current?.style.setProperty("--at", `${(ms / Math.max(1, film.facts.durationMs)) * 100}%`);
  }

  function scrub(ms: number) {
    setIsPlaying(false);
    if (video.current) video.current.currentTime = ms / 1000;
    showTime(ms);
  }

  /** "0:12 · 720p · 14 MB" */
  function noteOf(): string {
    if (!film || isTooLong) return t("videoTooLong");
    const seconds = Math.round((clip.endMs - clip.startMs) / 1000);
    const { width, height } = plan ?? film.facts;
    // 0: the phone did not say.
    const bytes = plan?.bytes ?? film.media.size;
    return [`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`, `${Math.min(width, height)}p`, ...(bytes ? [formatBytes(bytes)] : [])].join(" · ");
  }

  /** Puts something in the middle of what is seen, upright there. */
  function put(photo: PhotoItem, make: (look: Look) => Unplaced) {
    const { id: photoId, size: whole } = photo;
    if (!whole) return;
    photos.edit(photoId, (now) => {
      const id = Math.max(0, ...now.items.map((item) => item.id)) + 1;
      const { look } = now;
      const { x, y } = apply(invert(cropView(look, whole, 1)), { x: look.crop.width / 2, y: look.crop.height / 2 });
      return { ...now, items: [...now.items, { ...make(look), id, x, y, scale: 1, turn: -turnOf(look) }] };
    });
  }

  function stamp(photo: PhotoItem, { picture, width, height, moving }: StampPicture) {
    put(photo, ({ crop: seen }) => {
      const by = (Math.min(seen.width, seen.height) * STAMP_WIDTH) / Math.max(width, height);
      return { kind: "stamp", picture, moving, width: width * by, height: height * by };
    });
  }

  function pictureOf(sticker: Sticker): Promise<StampPicture> {
    const { stickers } = usePhotoSessionStore.getState().sessions[sessionKey];
    const known = stickers.get(sticker.id);
    if (known) return known;
    const picture = stickerStamp(sticker);
    stickers.set(sticker.id, picture);
    picture.catch(() => stickers.delete(sticker.id));
    return picture;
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
    setIsPlaying(false);
    if (next === "text") openText(null);
    else setTool(next);
  }

  async function send() {
    if (isSending) return;
    setIsPlaying(false);
    // Before any is made, which can take long. The others stay here for the next message.
    const going = items.slice(0, maxFiles);
    notifyRejected(items.slice(maxFiles).map(({ media }) => ({ name: media.name })), { reason: "count", max: MAX_ATTACHMENTS_PER_MESSAGE });
    const tooLong = going.find((item) => isItemTooLong(item, maxBytes));
    if (tooLong) {
      photos.select(tooLong.id);
      return addToast("error", t("videoTooLong"));
    }
    // This screen may be gone before they are done.
    const { change } = usePhotoSessionStore.getState();
    const frames = usePhotoSessionStore.getState().sessions[sessionKey]?.frames;
    if (!frames) return;
    const stopper = new AbortController();
    change(sessionKey, () => ({ part: 0, stopper }));
    const message = onSend();
    try {
      const finished = await finishItems(going, {
        maxBytes, frames, signal: stopper.signal, onPart: (next) => change(sessionKey, () => ({ part: next })),
      });
      message.send(finished.map((file, i) => ({ id: going[i].id, file })));
    } catch (err) {
      change(sessionKey, () => ({ part: null, stopper: null }));
      message.giveBack();
      const { says, itemId } = err instanceof NotFinished ? err : { says: "photoFailed" };
      if (!says) return;
      addToast("error", t(says));
      // With several it does not say which.
      if (itemId !== undefined) change(sessionKey, () => ({ currentId: itemId }));
    }
  }

  const add = (more: Media[]) => photos.add(onAdmit(more.filter((one) => isPhoneVideo(one) || /^(image|video)\//.test(one.type)), items.length));
  function addMore() {
    // Its sound would be in what is recorded next.
    setIsPlaying(false);
    screen.current?.querySelector<HTMLVideoElement>("video[controls]")?.pause();
    onCamera(items.length, add, () => cameraInput.current?.click());
  }
  const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    add(Array.from(e.target.files ?? []));
    e.target.value = "";
  };

  return createPortal(<>
    <section ref={screen} tabIndex={-1} className="photo-screen" role="dialog" aria-modal="true" aria-label={t("photoEditor")} data-hands-on={isHandsOn} inert={isSending}
      onKeyDown={(e) => {
        // A window opened from here is no part of this one, though its keys come by.
        if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
        step();
      }}>
      {tool === "crop" && canEdit ? (
        <CropTool source={source} size={size} edit={edit} onCancel={() => setTool(null)}
          onDone={(look) => { photos.edit(current.id, (now) => withLook(now, look, size)); setTool(null); }} />
      ) : canEdit ? (
        <PhotoStage key={current.id} ref={setBox} scale={scale} source={source} size={size} edit={edit} brush={tool === "draw" ? brush : null}
          video={film ? (view) => (
            <StageVideo ref={video} video={film.media} poster={film.facts.poster} size={size} edit={edit} view={view} scale={scale} clip={clip}
              isPlaying={isPlaying && !isSending} onPlaying={setIsPlaying} onTime={showTime} />
          ) : undefined} onTap={film ? () => setIsPlaying(!isPlaying) : undefined}
          hiddenId={writing?.label?.id ?? null} onCommit={(by) => photos.edit(current.id, by)} onEditText={openText} onHandsOn={setIsHandsOn} />
      ) : (
        <div className="photo-stage">
          {current?.isVideo && current.media instanceof File ? <FileVideo key={current.id} file={current.media} />
            : current?.isClosed ? <p>{t(current.isVideo ? "videoClosed" : "photoClosed")}</p> : <LoadingIndicator />}
        </div>
      )}

      {tool !== "crop" && !writing && (
        <PhotoTop onLeave={() => void leave()} isDrawing={tool === "draw"} onTool={canEdit ? openTool : undefined}
          onUndo={current?.history?.past.length ? () => photos.undo(current.id) : undefined} onRedo={current?.history?.future.length ? () => photos.redo(current.id) : undefined} />
      )}
      {film && !tool && !writing && (
        <TrimBar key={current.id} facts={film.facts} clip={clip} note={noteOf()} isTooLong={isTooLong} isPlaying={isPlaying} playhead={playhead}
          onPlay={() => setIsPlaying(!isPlaying)} onChange={setClip} onScrub={scrub} />
      )}
      {tool === "draw" && <DrawPanel brush={brush} onChange={setBrush} onDone={() => setTool(null)} />}
      {!tool && !writing && (
        <footer className="photo-foot">
          <PhotoStrip items={items} currentId={current?.id ?? -1} onSelect={(id) => { setIsPlaying(false); photos.select(id); }} onRemove={photos.remove} />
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
            pictureOf(sticker).then((picture) => stamp(current, picture)).catch((err) => {
              console.error("[photoEditor] a sticker could not be read:", err);
              addToast("error", t("photoStickerFailed"));
            });
          } : undefined} />
      )}
      {writing && <TextTool first={writing.first} onDone={write} />}
      {stickerPlace && <StickersModal place={stickerPlace} onClose={() => setStickerPlace(null)} />}
    </section>
    {isSending && items.some((item) => isPhoneVideo(item.media)) && <BusyScreen part={part} onStop={stop} />}
  </>, document.body,
  );
}
