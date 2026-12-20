/** MessageAttachments — Renders file/image attachments for a message. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveMime } from "../../hooks/useAttachmentViewer";
import { resolveAssetUrl } from "../../utils/constants";
import { formatBytes } from "../../utils/formatBytes";
import GroupAttachment from "../group/GroupAttachment";
import EncryptedAttachment from "./EncryptedAttachment";
import BubbleAudio from "./BubbleAudio";
import PhotoThumbnail from "../viewers/PhotoThumbnail";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import type { ChatAttachment, ChatMessage } from "../../hooks/useChatContext";

type MessageAttachmentsProps = {
  message: ChatMessage;
  pending?: boolean;
  openMedia: ((id: string, name: string, mime: string) => void) | null;
  phone: boolean;
  stamp: React.ReactNode;
};

function MessageAttachments({ message, phone, stamp, openMedia, pending }: MessageAttachmentsProps) {
  const attachments = message.attachments;
  const group = useRef<HTMLDivElement>(null);
  // Observe the whole group once. Keep it active afterwards so scrolling away
  // never interrupts playback or forces a second download on the way back.
  const [reached, setReached] = useState(false);
  const defer = !pending && !reached && typeof IntersectionObserver !== "undefined" &&
    attachments?.some((attachment, index) => {
      const meta = message.encryption_version === 1 ? message.e2ee_file_keys?.[index] : undefined;
      return meta ? meta.mimeType.startsWith("image/") || (meta.mimeType.startsWith("video/") && !!attachment.thumb_url)
        : resolveMime(attachment).startsWith("audio/");
    });
  useEffect(() => {
    const node = group.current;
    if (!defer || !node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setReached(true);
    }, { root: node.closest(".messages-scroll"), rootMargin: "640px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [defer]);

  const wasPending = useRef(pending);
  useLayoutEffect(() => {
    // The same nonce keeps this mounted when the stored message replaces its preview.
    const confirmed = wasPending.current && !pending;
    wasPending.current = pending;
    const el = group.current;
    if (!confirmed || !el?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const settle = el.animate([
      { translate: "0 14px", scale: .9, opacity: .55 },
      { translate: "0 0", scale: 1, opacity: 1 },
    ], { duration: 240, easing: "ease-out" });
    return () => settle?.cancel();
  }, [pending]);
  const openViewer = useFileViewerStore((s) => s.open);
  if (!attachments || attachments.length === 0) return null;

  function open(att: ChatAttachment) {
    openViewer({
      src: resolveAssetUrl(att.file_url),
      filename: att.filename,
      mime: att.mime_type ?? "",
      size: att.file_size ?? null,
    });
  }

  return (
    <div className="msg-attachments" ref={group}>
      {attachments.map((attachment, idx) => {
        if (message.groupMembership) return <GroupAttachment key={attachment.id} file={attachment} openMedia={openMedia} />;
        // E2EE encrypted file — decrypt via EncryptedAttachment
        const fileMeta = message.encryption_version === 1
          ? message.e2ee_file_keys?.[idx]
          : undefined;

        if (fileMeta) {
          return (
            <EncryptedAttachment
              key={attachment.id}
              attachment={attachment}
              fileMeta={fileMeta}
              openMedia={openMedia}
              phone={phone}
              deferPreview={defer}
            />
          );
        }

        // Plaintext file — render directly
        const mime = resolveMime(attachment);
        const isImage = mime.startsWith("image/");
        const isVideo = mime.startsWith("video/");
        const isAudio = mime.startsWith("audio/");

        if (isImage) {
          return (
            <button
              key={attachment.id}
              type="button"
              className="msg-attachment-imgbtn"
              onClick={() => openMedia ? openMedia(attachment.id, attachment.filename, mime) : open(attachment)}
              aria-label={attachment.filename}
            >
              {/* The preview when there is one — the original is only fetched once opened. Width
                  and height come from the stored dimensions so the list does not reflow on load. */}
              <PhotoThumbnail mediaId={attachment.id}
                src={resolveAssetUrl(attachment.thumb_url ?? attachment.file_url)}
                alt={attachment.filename}
                className="msg-attachment-img"
                loading="lazy"
                width={attachment.thumb_width ?? undefined}
                height={attachment.thumb_height ?? undefined}
              />
            </button>
          );
        }

        if (isVideo) {
          // With a poster the video itself is untouched until play (preload="none"). Without one,
          // #t=0.1 makes the browser seek and paint a frame — mobile paints nothing otherwise, so
          // the message showed a black box. playsInline stops iOS hijacking the tap.
          const posterUrl = attachment.thumb_url ? resolveAssetUrl(attachment.thumb_url) : null;
          if (openMedia) return (
            <button key={attachment.id} type="button" className="msg-attachment-imgbtn msg-video-preview"
              aria-label={attachment.filename} onClick={() => openMedia(attachment.id, attachment.filename, mime)}>
              <video className="msg-attachment-video" muted playsInline poster={posterUrl ?? undefined}
                src={resolveAssetUrl(attachment.file_url) + (posterUrl ? "" : "#t=0.1")}
                preload={posterUrl ? "none" : "metadata"} />
              <span className="attachment-play-badge" aria-hidden />
            </button>
          );
          return (
            <video
              key={attachment.id}
              src={resolveAssetUrl(attachment.file_url) + (posterUrl ? "" : "#t=0.1")}
              poster={posterUrl ?? undefined}
              controls
              playsInline
              className="msg-attachment-video"
              preload={posterUrl ? "none" : "metadata"}
            />
          );
        }

        if (isAudio) {
          if (phone) return <BubbleAudio key={attachment.id} src={resolveAssetUrl(attachment.file_url)}
            attachment={attachment} defer={defer} onOpen={() => open(attachment)} />;
          return (
            <audio
              key={attachment.id}
              src={resolveAssetUrl(attachment.file_url)}
              controls
              className="msg-attachment-audio"
              preload={defer ? "none" : "metadata"}
            />
          );
        }

        return (
          <button
            key={attachment.id}
            type="button"
            onClick={() => open(attachment)}
            className="msg-attachment-file"
          >
            <svg
              className="msg-attachment-file-icon"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m.75 12l3 3m0 0l3-3m-3 3v-6m-1.5-9H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
            <div style={{ minWidth: 0 }}>
              <p className="msg-attachment-file-name">
                {attachment.filename}
              </p>
              {attachment.file_size && (
                <p className="msg-attachment-file-size">
                  {formatBytes(attachment.file_size)}
                </p>
              )}
            </div>
          </button>
        );
      })}
      {stamp}
    </div>
  );
}

export default MessageAttachments;
