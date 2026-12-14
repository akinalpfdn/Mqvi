import { OpenMedia } from "../viewers/mediaContext";
import PhotoThumbnail from "../viewers/PhotoThumbnail";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFileViewerStore, type FileViewerItem } from "../../stores/fileViewerStore";
import { resolveAssetUrl } from "../../utils/constants";
import { formatBytes } from "../../utils/formatBytes";
import EncryptedAttachment from "./EncryptedAttachment";
import type { SharedFile } from "./sharedItems";

export default function SharedAttachment({ file, media }: { file: SharedFile; media: boolean }) {
  const { attachment, fileMeta, name, mime } = file;
  const openMedia = useContext(OpenMedia);
  const tile = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!media || typeof IntersectionObserver === "undefined");
  const [failed, setFailed] = useState(false);
  const opened = useRef<FileViewerItem | null>(null);

  // Wait until the tile is near the viewport before decrypting or seeking a video frame.
  useEffect(() => {
    if (visible || !tile.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: "160px" });
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [visible]);

  // A live delete, block or permission change can remove the source underneath the viewer.
  useLayoutEffect(() => () => {
    const viewer = useFileViewerStore.getState();
    if (opened.current && viewer.item === opened.current) viewer.close();
  }, []);

  function open(item: FileViewerItem) {
    if (!tile.current) return;
    opened.current = item;
    useFileViewerStore.getState().open(item);
  }

  function showOriginal() {
    if (media && openMedia) return openMedia(attachment.id, name, mime);
    open({ src: resolveAssetUrl(attachment.file_url), filename: name, mime, size: attachment.file_size });
  }

  const video = mime.startsWith("video/");
  return <div ref={tile} className={media ? "shared-tile" : "shared-file"}>
    {visible && (fileMeta
      ? <EncryptedAttachment attachment={attachment} fileMeta={fileMeta} onOpen={open} openMedia={openMedia} />
      : media ? <button className="msg-attachment-imgbtn" aria-label={name} onClick={showOriginal}>
        {failed ? <span>{name}</span> : video && !attachment.thumb_url
          ? <video src={resolveAssetUrl(attachment.file_url) + "#t=0.1"} muted playsInline preload="metadata"
            onError={() => setFailed(true)} />
          : <PhotoThumbnail mediaId={attachment.id} src={resolveAssetUrl(attachment.thumb_url ?? attachment.file_url)} alt="" loading="lazy"
            onError={() => setFailed(true)} />}
        {video && <span className="attachment-play-badge" aria-hidden="true" />}
      </button> : <button className="msg-attachment-file" onClick={showOriginal}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H5v20h14V7zM14 2v6h5M9 13h6m-6 4h4" /></svg>
        <span><strong dir="auto">{name}</strong>{attachment.file_size != null && <small>{formatBytes(attachment.file_size)}</small>}</span>
      </button>)}
  </div>;
}
