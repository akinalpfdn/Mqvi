/** StickerPicture — one sticker in a box its place sizes. Loaded and moving only while near the view. */

import { useEffect, useRef } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { resolveAssetUrl } from "../../utils/constants";
import { useStickerStore } from "../../stores/stickerStore";
import type { MessageSticker } from "../../types";
import { usePictureLoad } from "./usePictureLoad";
import "./stickers.css";

type StickerPictureProps = {
  sticker: MessageSticker;
  /** Empty where the control around it already says what it is. */
  label: string;
  /** Shows one that was taken down too, as long as its picture is kept. */
  forAdmin?: boolean;
};

function StickerPicture({ sticker, label, forAdmin = false }: StickerPictureProps) {
  const box = useRef<HTMLSpanElement>(null);
  const isStill = useMediaQuery("(prefers-reduced-motion: reduce)") && sticker.animated;
  const isTakenDown = useStickerStore((s) => s.removedIds.has(sticker.id)) || !!sticker.removed;
  const src = isTakenDown && !forAdmin ? "" : resolveAssetUrl(sticker.file_url);
  const { attempt, isShown, isMissing, onLoad, onError } = usePictureLoad(box, src, sticker.animated && !isStill);
  // A try that goes on behind the mark for a missing one says nothing yet.
  const picture = { src, label: isMissing ? "" : label, hidden: isMissing, onLoad, onError };

  return (
    <span ref={box} className="sticker-picture">
      {isMissing && (
        <svg className="sticker-missing" viewBox="0 0 24 24" role={label ? "img" : undefined} aria-label={label || undefined}
          aria-hidden={!label || undefined}>
          <path d="M14 21H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v7zM14 21v-3a4 4 0 0 1 4-4h3M8 8l5 5m0-5-5 5" />
        </svg>
      )}
      {isShown && src && (isStill ? <FirstFrame key={attempt} {...picture} /> : <Picture key={attempt} {...picture} />)}
    </span>
  );
}

type PictureProps = { src: string; label: string; hidden: boolean; onLoad: () => void; onError: () => void };

function Picture({ label, ...img }: PictureProps) {
  return <img {...img} alt={label} draggable={false} decoding="async" />;
}

/** For who asked for less motion: a canvas takes only the first picture of an animation. */
function FirstFrame({ src, label, hidden, onLoad, onError }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const tell = useRef({ onLoad, onError });
  useEffect(() => { tell.current = { onLoad, onError }; });

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const target = canvas.current;
      if (!target) return;
      target.width = image.naturalWidth;
      target.height = image.naturalHeight;
      target.getContext("2d")?.drawImage(image, 0, 0);
      tell.current.onLoad();
    };
    image.onerror = () => tell.current.onError();
    image.src = src;
    return () => { image.onload = image.onerror = null; };
  }, [src]);

  return <canvas ref={canvas} hidden={hidden} role={label ? "img" : undefined} aria-label={label || undefined} aria-hidden={!label || undefined} />;
}

export default StickerPicture;
