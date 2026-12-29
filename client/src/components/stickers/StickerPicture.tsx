/** StickerPicture — one sticker in a box its place sizes. Loaded and moving only while near the view. */

import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { resolveAssetUrl } from "../../utils/constants";
import { useStickerStore } from "../../stores/stickerStore";
import type { MessageSticker } from "../../types";
import { useNearView } from "./useNearView";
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
  const isNear = useNearView(box, sticker.animated && !isStill);
  // By address: a newer link to the same picture is worth another try.
  const [failed, setFailed] = useState<string | null>(null);
  const src = resolveAssetUrl(sticker.file_url);
  const isTakenDown = useStickerStore((s) => s.removedIds.has(sticker.id)) || sticker.removed;
  const isMissing = (isTakenDown && !forAdmin) || !src || failed === src;

  return (
    <span ref={box} className="sticker-picture">
      {isMissing ? (
        <svg className="sticker-missing" viewBox="0 0 24 24" role={label ? "img" : undefined} aria-label={label || undefined}
          aria-hidden={!label || undefined}>
          <path d="M14 21H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v7zM14 21v-3a4 4 0 0 1 4-4h3M8 8l5 5m0-5-5 5" />
        </svg>
      ) : isNear && (isStill
        ? <FirstFrame src={src} label={label} onError={() => setFailed(src)} />
        : <img src={src} alt={label} draggable={false} decoding="async" onError={() => setFailed(src)} />)}
    </span>
  );
}

/** For who asked for less motion: a canvas takes only the first picture of an animation. */
function FirstFrame({ src, label, onError }: { src: string; label: string; onError: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const failed = useRef(onError);
  useEffect(() => { failed.current = onError; });

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const target = canvas.current;
      if (!target) return;
      target.width = image.naturalWidth;
      target.height = image.naturalHeight;
      target.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.onerror = () => failed.current();
    image.src = src;
    return () => { image.onload = image.onerror = null; };
  }, [src]);

  return <canvas ref={canvas} role={label ? "img" : undefined} aria-label={label || undefined} aria-hidden={!label || undefined} />;
}

export default StickerPicture;
