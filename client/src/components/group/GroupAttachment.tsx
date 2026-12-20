import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatAttachment } from "../../hooks/useChatContext";
import { downloadGroupFile } from "../../api/groupChat";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { resolveMime } from "../../hooks/useAttachmentViewer";
import { formatBytes } from "../../utils/formatBytes";
import PhotoThumbnail from "../viewers/PhotoThumbnail";

type Props = {
  file: ChatAttachment;
  openMedia: ((id: string, name: string, mime: string) => void) | null;
};

// An ordinary image URL cannot carry the native file credential. Scope the
// preview URL to its row, and leave large files/videos untouched until tapped.
export default function GroupAttachment({ file, openMedia }: Props) {
  const { t } = useTranslation("dm");
  const mime = resolveMime(file);
  const image = mime.startsWith("image/");
  const button = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  const { file_url, filename, file_size } = file;

  useEffect(() => {
    const control = new AbortController();
    let src = "";
    async function load() {
      try {
        const blob = await downloadGroupFile(file_url, control.signal);
        if (control.signal.aborted) return;
        src = URL.createObjectURL(blob);
        setUrl(src);
        if (attempt && !image) useFileViewerStore.getState().open({ src, filename, mime, size: file_size });
      } catch {
        if (!control.signal.aborted) setError(true);
      }
    }
    let observer: IntersectionObserver | undefined;
    if (attempt) void load();
    else if (image && (file_size ?? 0) <= 8 * 1024 * 1024 && button.current) {
      if (typeof IntersectionObserver === "undefined") void load();
      else {
        observer = new IntersectionObserver((items) => {
          if (!items.some((i) => i.isIntersecting)) return;
          observer?.disconnect();
          void load();
        }, { rootMargin: "240px" });
        observer.observe(button.current);
      }
    }
    return () => {
      observer?.disconnect();
      control.abort();
      if (src) {
        const viewer = useFileViewerStore.getState();
        if (viewer.item?.src === src) viewer.close();
        URL.revokeObjectURL(src);
      }
    };
  }, [attempt, file_url, file_size, filename, image, mime]);

  function open() {
    if (openMedia && (image || mime.startsWith("video/"))) openMedia(file.id, filename, mime);
    else if (url) useFileViewerStore.getState().open({ src: url, filename, mime, size: file_size });
    else { setError(false); setAttempt(attempt + 1); }
  }
  return <button ref={button} className={image && url ? "msg-attachment-imgbtn" : "msg-attachment-file group-file"}
    disabled={!!attempt && !error && !url} onClick={open} type="button" aria-label={filename}>
    {image && url ? <PhotoThumbnail mediaId={file.id} src={url} alt={filename} className="msg-attachment-img" /> :
      <><span>{filename}</span><small>{error ? t("groupRetry") : attempt && !url ? t("common:loading") : formatBytes(file_size ?? 0)}</small></>}
  </button>;
}
