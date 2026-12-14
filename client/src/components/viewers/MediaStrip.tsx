import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { decryptThumbnail } from "../../crypto/fileEncryption";
import { resolveAssetUrl } from "../../utils/constants";
import type { GalleryControls, GalleryEntry } from "./mediaContext";

// Only visible thumbnails and the immediate neighbors may load. Never decrypt a full file
// for the strip, and never leave a plaintext object URL behind after a scroll or close.
export function MediaPreview({ entry }: { entry: GalleryEntry }) {
  const { attachment, fileMeta, mime } = entry;
  const [decrypted, setDecrypted] = useState<string>();
  const [failed, setFailed] = useState(false);
  const video = mime.startsWith("video/");
  const thumb = attachment.thumb_url;
  const key = fileMeta?.key;
  const iv = fileMeta?.thumbIv;
  useEffect(() => {
    if (!key || !thumb || !iv) return;
    const controller = new AbortController();
    let blob: string | undefined;
    void decryptThumbnail(resolveAssetUrl(thumb), key, iv, controller.signal).then((url) => {
      if (controller.signal.aborted) return URL.revokeObjectURL(url);
      blob = url;
      setDecrypted(url);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [key, thumb, iv]);

  const src = fileMeta ? decrypted : resolveAssetUrl(thumb ?? attachment.file_url);
  return <>
    {!failed && src && (video && !thumb
      ? <video muted playsInline preload="metadata" src={src + "#t=0.1"} onError={() => setFailed(true)} />
      : <img draggable={false} alt="" src={src} onError={() => setFailed(true)} />)}
    {video ? <svg className="viewer-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>
      : (failed || !src) && <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4" /><path d="m4 18 5-6 4 4 3-5 5 7" /></svg>}
  </>;
}

export default function MediaStrip({ entries, index, select }: GalleryControls) {
  const { t } = useTranslation("viewer");
  const strip = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState<Set<string>>(new Set());
  const lastActive = useRef<string | null>(null);
  const active = entries[index].attachment.id;
  useLayoutEffect(() => {
    const row = strip.current;
    const button = row?.children[index];
    if (!row || !(button instanceof HTMLElement)) return;
    const instant = !lastActive.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    lastActive.current = active;
    row.scrollTo?.({ left: button.offsetLeft - (row.clientWidth - button.offsetWidth) / 2,
      behavior: instant ? "instant" : "smooth" });
  }, [index, active]);

  useEffect(() => {
    const root = strip.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((changes) => {
      setVisible((prev) => {
        const next = new Set(prev);
        for (const change of changes) {
          const id = (change.target as HTMLElement).dataset.media;
          if (id) {
            if (change.isIntersecting) next.add(id);
            else next.delete(id);
          }
        }
        return next;
      });
    }, { root, rootMargin: "0px 72px" });
    for (const button of Array.from(root.children)) observer.observe(button);
    return () => observer.disconnect();
  }, [entries]);

  return <div className="viewer-strip" role="group" aria-label={t("media")} ref={strip}>
    {entries.map((entry, i) => {
      const id = entry.attachment.id;
      return <button key={id} data-media={id} aria-current={index === i ? "true" : undefined}
        aria-label={entry.name + ", " + (i + 1) + " / " + entries.length}
        onClick={() => select(i)} tabIndex={index === i ? 0 : -1}>
        {(Math.abs(index - i) <= 1 || visible.has(id)) && <MediaPreview entry={entry} />}
      </button>;
    })}
  </div>;
}
