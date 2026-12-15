/**
 * FileViewerOverlay — in-app viewer for images, video, audio, PDF, DOCX, XLSX.
 * Dispatches by MIME type. Heavy parsers (mammoth, xlsx, react-pdf) are
 * dynamic-imported so plain chat sessions never load them.
 *
 * Size guard: docs and PDFs above PREVIEW_SIZE_LIMIT skip preview and show
 * a Download fallback to avoid hanging the browser on large parses.
 *
 * Object URL ownership: the overlay never allocates URLs for the source.
 * The caller owns the lifecycle (EncryptedAttachment keeps blob URLs alive
 * while it is mounted; plaintext callers pass plain asset URLs).
 */

import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { CopyFeedback } from "../shared/CopyFeedback";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { TransformWrapper, TransformComponent, type ReactZoomPanPinchContentRef } from "react-zoom-pan-pinch";
import DOMPurify from "dompurify";
import { useFileViewerStore, type FileViewerItem } from "../../stores/fileViewerStore";
import { isInlineVideo, isVideoFile } from "../../utils/inlineMedia";
import { useToastStore } from "../../stores/toastStore";
import { useIsTouch } from "../../hooks/useMediaQuery";
import { useBackHandler } from "../../hooks/useBackHandler";
import { downloadAttachment } from "../../native/attachmentDownload";
import { isCapacitor, SERVER_URL } from "../../utils/constants";
import { copyImageToClipboard } from "./imageClipboard";
import LoadingIndicator from "../shared/LoadingIndicator";
import MediaStage from "./MediaStage";
import MediaStrip from "./MediaStrip";
import { usePhotoMotion } from "./usePhotoMotion";
import type { GalleryControls } from "./mediaContext";
import "./MediaGallery.css";
import { formatBytes } from "../../utils/formatBytes";

function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable;
}

const PREVIEW_SIZE_LIMIT = 10 * 1024 * 1024; // 10 MB

// <style> tags are intentionally stripped (CSS rules are unscoped and would
// leak to the rest of the app); inline `style` attributes carry mammoth's
// per-element formatting.
function sanitizeHtml(input: string): string {
  return DOMPurify.sanitize(input, {
    ALLOWED_TAGS: [
      "a", "abbr", "b", "br", "code", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6",
      "hr", "i", "img", "li", "ol", "p", "pre", "span", "strong", "sub", "sup",
      "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul",
    ],
    ALLOWED_ATTR: ["href", "src", "alt", "title", "colspan", "rowspan", "class", "style"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|data:image\/[a-z+]+;base64,)/i,
  }) as unknown as string;
}

/** Unknown size reads as an em dash rather than "0 B", which would be a claim we cannot make. */
function formatSize(bytes: number | null): string {
  if (bytes == null || bytes === 0) return "—";
  return formatBytes(bytes);
}

function classifyMime(mime: string, filename: string): "image" | "video" | "audio" | "pdf" | "docx" | "xlsx" | "other" {
  const m = (mime || "").toLowerCase();
  const name = (filename || "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  // Extension, not the declared type, and only the containers the serve layer hands back inline —
  // the thumbnail already refuses to promise a .mkv is playable, and opening it must not put a
  // full-screen player in front of a file the browser will never render.
  if (m.startsWith("video/") || isVideoFile(name)) {
    return isInlineVideo(name) ? "video" : "other";
  }
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (
    m === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    name.endsWith(".docx")
  ) return "docx";
  if (
    m === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    name.endsWith(".xlsx") ||
    name.endsWith(".xlsm")
  ) return "xlsx";
  return "other";
}

function FileViewerOverlay() {
  const item = useFileViewerStore((s) => s.item);
  const close = useFileViewerStore((s) => s.close);
  const location = useLocation();

  // A gallery renders in the source conversation, but shares the app-level escape and scroll lock.
  const visible = !!item;
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !useFileViewerStore.getState().item?.gallery) close();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [visible, close]);

  // Auto-close on route change. E2EE attachments revoke their blob URL when
  // their parent message unmounts (channel switch), which would leave the
  // overlay with a dangling src. Closing on navigation avoids that and matches
  // user expectation that "leaving the screen" hides the viewer.
  useEffect(() => {
    if (item) close();
    // We intentionally only react to pathname changes, not to `item` toggling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  if (!item || item.gallery) return null;
  return createPortal(<OverlayShell item={item} onClose={close} />, document.body);
}

type ShellProps = { item: FileViewerItem; onClose: () => void; gallery?: GalleryControls };

export function OverlayShell({ item, onClose: close, gallery }: ShellProps) {
  const { t } = useTranslation("viewer");
  const imageRef = useRef<HTMLImageElement>(null);
  const isTouch = useIsTouch();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const zoom = useRef<ReactZoomPanPinchContentRef | null>(null);
  const [failedSrc, setFailedSrc] = useState<string>();
  const kind = classifyMime(item.mime, item.filename);
  const photoId = kind === "image" ? gallery?.entries[gallery.index]?.attachment.id : undefined;
  const failed = !!gallery?.error || failedSrc === item.src;
  const motion = usePhotoMotion(photoId, containerRef, imageRef, zoom, close, failed);
  const onClose = motion.dismiss;

  // A transparent original may otherwise be decoded only when the flight ends.
  // Start early, including when a decrypted URL arrives during the transition.
  useEffect(() => {
    if (!photoId || !item.src || failed || !containerRef.current?.hasAttribute("data-photo-moving")) return;
    // Load/error events still own the handoff and CORS fallback if decode is interrupted.
    void imageRef.current?.decode?.().catch(() => {});
  }, [photoId, item.src, failed]);

  useEffect(() => {
    if (!gallery) return;
    function move(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (!gallery || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isTextEntry(document.activeElement)) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (document.fullscreenElement || (zoom.current?.state.scale ?? 1) > 1.01) return;
      e.preventDefault();
      e.stopPropagation();
      gallery.select(gallery.index + (e.key === "ArrowLeft" ? -1 : 1));
    }
    document.addEventListener("keydown", move, true);
    return () => document.removeEventListener("keydown", move, true);
  }, [gallery, onClose]);

  const downloadHref = item.downloadHref ?? item.src;
  const [downloading, setDownloading] = useState(false);
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => () => transfer.current?.abort(), [downloadHref]);
  const download = async () => {
    if (downloading) return;
    const controller = new AbortController();
    transfer.current = controller;
    setDownloading(true);
    const { addToast } = useToastStore.getState();
    try {
      const result = await downloadAttachment(downloadHref, item.filename, item.mime, controller.signal);
      if (result !== "cancelled") addToast("success", t(result === "downloads" ? "downloaded" : "saved"));
    } catch {
      addToast("error", t("downloadFailed"));
    } finally {
      transfer.current = null;
      setDownloading(false);
    }
  };

  function downloadButton(fallback = false) {
    const className = fallback ? "file-viewer-btn file-viewer-fallback-download" : "file-viewer-btn";
    const label = t("download");
    const content = gallery && !fallback ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></svg> : label;
    if (isCapacitor()) {
      return <button type="button" className={className} aria-label={label} title={label}
        onClick={download} disabled={downloading} aria-busy={downloading}>
        {downloading ? <LoadingIndicator decorative /> : content}
      </button>;
    }
    return <a className={className} href={downloadHref} download={item.filename} target="_blank"
      rel="noopener noreferrer" aria-label={label} title={label}>{content}</a>;
  }
  const tooLargeForPreview =
    (kind === "pdf" || kind === "docx" || kind === "xlsx") &&
    item.size != null &&
    item.size > PREVIEW_SIZE_LIMIT;

  function onBackdropClick(e: React.MouseEvent<HTMLDivElement>) {
    // Touch never closes on a tap — closing on tap leaks the synthesized click through to the
    // message behind the overlay once it unmounts (reopening it). Touch closes via swipe / back /
    // the close button. Desktop keeps click-outside-to-close.
    if (isTouch) return;
    if (e.button !== 0) return;
    if (e.target === e.currentTarget) onClose();
  }

  // Android back / gesture closes the viewer only, without navigating the app's route.
  useBackHandler(onClose);

  // Focus trap + initial focus + restore on close.
  // Tab/Shift+Tab cycle through focusable elements inside the overlay; focus
  // never escapes to elements behind the modal.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    // On touch, restoring focus to the composer on close reopens the soft keyboard — so watching
    // a video flaps the keyboard on every open/close. Blur it on open (keyboard closes cleanly)
    // and skip the restore on close. Desktop keeps focus restore for keyboard navigation.
    const restoreFocus = !(isTouch && isTextEntry(previouslyFocused));
    if (!restoreFocus) previouslyFocused?.blur?.();
    // Defer initial focus to next frame so the close button is mounted.
    const id = requestAnimationFrame(() => closeBtnRef.current?.focus());

    function onKey(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const root = containerRef.current;
      if (!root) return;
      const focusables = root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input, select, textarea'
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("keydown", onKey);
      if (restoreFocus) previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, [isTouch]);

  let body: ReactNode;
  if (gallery && failed) {
    body = <div className="viewer-error" role="alert">
      {t("previewFailed")}
      <button className="file-viewer-btn" onClick={() => { setFailedSrc(undefined); gallery.retry(); }}>{t("common:errorRetry")}</button>
    </div>;
  } else if (gallery && !item.src) {
    body = <div className="viewer-error" role="status">{t("loading")}</div>;
  } else if (tooLargeForPreview) {
    body = (
      <FallbackPanel
        message={t("previewTooLarge", { size: formatSize(item.size) })}
        download={downloadButton(true)}
      />
    );
  } else if (kind === "image") {
    body = <ImageViewer key={item.src} imageRef={imageRef} src={item.src} filename={item.filename} onClose={onClose}
      isTouch={isTouch} zoom={zoom} onError={() => setFailedSrc(item.src)} />;
  } else if (kind === "video") {
    body = <VideoViewer key={item.src} src={item.src} onError={() => setFailedSrc(item.src)} />;
  } else if (kind === "audio") {
    body = <AudioViewer src={item.src} filename={item.filename} />;
  } else if (kind === "pdf") {
    body = <PdfViewer src={item.src} />;
  } else if (kind === "docx") {
    body = <DocxViewer src={item.src} />;
  } else if (kind === "xlsx") {
    body = <XlsxViewer src={item.src} />;
  } else {
    body = (
      <FallbackPanel
        message={t("previewUnsupported")}
        download={downloadButton(true)}
      />
    );
  }

  return (<>
    <div
      ref={containerRef}
      data-photo={photoId ? "" : undefined}
      onLoadCapture={(e) => { if (e.target === imageRef.current) motion.loaded(); }}
      className={gallery ? "file-viewer-overlay viewer-gallery" : "file-viewer-overlay"}
      onContextMenu={gallery ? (event) => event.stopPropagation() : undefined}
      onClick={onBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-label={item.filename}
    >
      {/* Reuse the painted photo on touch devices. The separate flight frame is faster on desktop. */}
      {isTouch && photoId && <div className="viewer-photo-shade" aria-hidden="true" />}
      <div className="file-viewer-header">
        <div className="file-viewer-meta">
          <span className="file-viewer-filename" title={item.filename}>{item.filename}</span>
          <span className="file-viewer-size" aria-live="polite">
            {gallery && <>{gallery.index + 1} / {gallery.entries.length}{item.size != null && " · "}</>}
            {(!gallery || item.size != null) && formatSize(item.size)}
          </span>
        </div>
        <div className="file-viewer-actions">
          {gallery && <button className="file-viewer-btn" onClick={gallery.jump}
            title={t("common:sharedJump")} aria-label={t("common:sharedJump")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 1-8 8H8l-5 3 1-7a9 9 0 1 1 16-4Z" /><path d="M8 10h8m-8 4h5" /></svg>
          </button>}
          {!!item.src && kind === "image" && !failed && (
            <CopyImageButton key={item.src} item={item} imageRef={imageRef} compact={!!gallery} />
          )}
          {downloadHref && downloadButton()}
          <button
            ref={closeBtnRef}
            className="file-viewer-btn file-viewer-close"
            onClick={onClose}
            aria-label={t("close")}
          >
            &#x2715;
          </button>
        </div>
      </div>
      <div className="file-viewer-body" onClick={onBackdropClick}>
        {gallery || kind === "image" ? (
          <MediaStage gallery={gallery} zoom={zoom} touch={isTouch} close={close}
            motion={photoId && !failed ? motion : undefined}>{body}</MediaStage>
        ) : body}
      </div>
      {gallery && <MediaStrip {...gallery} />}
    </div>
    {gallery && <div className="viewer-photo-frame" aria-hidden="true">
      <img ref={motion.layer} className="viewer-photo-flight" alt="" draggable={false} />
    </div>}
  </>);
}

// ─── Per-type viewers ───

function CopyImageButton({ item, imageRef, compact }: {
  item: FileViewerItem; imageRef: RefObject<HTMLImageElement | null>; compact: boolean;
}) {
  const { t } = useTranslation("viewer");
  const addToast = useToastStore((s) => s.addToast);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  const { copied, beginCopy } = useCopyFeedback();
  async function copy() {
    if (pending.current) return;
    const done = beginCopy();
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    try {
      await copyImageToClipboard(item.src, item.mime, imageRef.current, request.signal);
      if (!request.signal.aborted) {
        done();
        addToast("success", t("copied"));
      }
    } catch {
      if (!request.signal.aborted) addToast("error", t("copyFailed"));
    } finally {
      if (!request.signal.aborted) {
        request.abort();
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <button className="file-viewer-btn" aria-label={t("copy")} title={t("copy")}
      disabled={busy} aria-busy={busy} onClick={copy}>
      {busy ? <LoadingIndicator decorative /> : <CopyFeedback copied={copied}>{compact ? <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="3" /><path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" /></svg> : t("copy")}</CopyFeedback>}
    </button>
  );
}

function ImageViewer({ src, filename, onClose, isTouch, zoom, onError, imageRef }: {
  imageRef: RefObject<HTMLImageElement | null>;
  src: string; filename: string; onClose: () => void; isTouch: boolean;
  zoom: RefObject<ReactZoomPanPinchContentRef | null>; onError: () => void;
}) {
  // Request readable pixels for signed mobile assets. Keep the display fallback for hosts without CORS.
  const [fallback, setFallback] = useState(false);
  const cors = isTouch && SERVER_URL && src.startsWith(SERVER_URL + "/") && !fallback;
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className="file-viewer-image-outer"
      onPointerDown={(e) => { start.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={(e) => {
        const from = start.current;
        if (!isTouch && from && e.button === 0 && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5
          && !(e.target instanceof HTMLImageElement)) onClose();
      }}>
      <TransformWrapper
        ref={zoom}
        doubleClick={{ mode: "reset" }}
        minScale={1}
        maxScale={6}
        initialScale={1}
        centerOnInit
      >
        <TransformComponent
          wrapperClass="file-viewer-image-wrap"
          contentClass="file-viewer-image-content"
        >
          <img ref={imageRef} crossOrigin={cors ? "anonymous" : undefined} src={src} alt={filename}
            className="file-viewer-image" draggable={false} onError={cors ? () => setFallback(true) : onError} />
        </TransformComponent>
      </TransformWrapper>
    </div>
  );
}

function VideoViewer({ src, onError }: { src: string; onError: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const player = video.current;
    return () => {
      if (player && !player.paused) player.pause();
    };
  }, []);
  return <video ref={video} className="file-viewer-video" controls playsInline autoPlay src={src} onError={onError} />;
}

function AudioViewer({ src, filename }: { src: string; filename: string }) {
  return (
    <div className="file-viewer-audio-wrap">
      <div className="file-viewer-audio-title">{filename}</div>
      <audio className="file-viewer-audio" controls autoPlay src={src} />
    </div>
  );
}

function PdfViewer({ src }: { src: string }) {
  const { t } = useTranslation("viewer");
  const [Lib, setLib] = useState<null | typeof import("react-pdf")>(null);
  const [numPages, setNumPages] = useState<number | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const mod = await import("react-pdf");
        // pdf.js worker — Vite will resolve and emit a hashed file.
        const workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        mod.pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
        if (mounted) setLib(mod);
      } catch (err) {
        console.error("[FileViewer] PDF lib load failed", err);
        if (mounted) setError(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  if (error) return <FallbackMessage message={t("previewFailed")} />;
  if (!Lib) return <FallbackMessage message={t("loading")} />;

  const { Document, Page } = Lib;
  return (
    <div className="file-viewer-pdf">
      <Document
        file={src}
        onLoadSuccess={({ numPages: n }) => setNumPages(n)}
        onLoadError={() => setError(true)}
        loading={<FallbackMessage message={t("loading")} />}
        error={<FallbackMessage message={t("previewFailed")} />}
      >
        {numPages
          ? Array.from({ length: numPages }, (_, i) => (
              <Page key={i + 1} pageNumber={i + 1} renderAnnotationLayer={false} renderTextLayer={false} />
            ))
          : null}
      </Document>
    </div>
  );
}

function DocxViewer({ src }: { src: string }) {
  const { t } = useTranslation("viewer");
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [{ default: mammoth }, buf] = await Promise.all([
          import("mammoth"),
          fetch(src).then((r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.arrayBuffer();
          }),
        ]);
        const result = await mammoth.convertToHtml({ arrayBuffer: buf });
        if (mounted) setHtml(sanitizeHtml(result.value));
      } catch (err) {
        console.error("[FileViewer] DOCX render failed", err);
        if (mounted) setError(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [src]);

  if (error) return <FallbackMessage message={t("previewFailed")} />;
  if (html == null) return <FallbackMessage message={t("loading")} />;
  // html has already been DOMPurify-sanitized in the effect above.
  return <div className="file-viewer-docx" dangerouslySetInnerHTML={{ __html: html }} />;
}

function XlsxViewer({ src }: { src: string }) {
  const { t } = useTranslation("viewer");
  type Sheet = { name: string; html: string };
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [XLSX, buf] = await Promise.all([
          import("xlsx"),
          fetch(src).then((r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.arrayBuffer();
          }),
        ]);
        const wb = XLSX.read(buf, { type: "array" });
        const out: Sheet[] = wb.SheetNames.map((name) => ({
          name,
          html: sanitizeHtml(XLSX.utils.sheet_to_html(wb.Sheets[name], { id: "" })),
        }));
        if (mounted) setSheets(out);
      } catch (err) {
        console.error("[FileViewer] XLSX render failed", err);
        if (mounted) setError(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [src]);

  if (error) return <FallbackMessage message={t("previewFailed")} />;
  if (!sheets) return <FallbackMessage message={t("loading")} />;
  if (sheets.length === 0) return <FallbackMessage message={t("previewUnsupported")} />;

  const sheet = sheets[active] ?? sheets[0];
  return (
    <div className="file-viewer-xlsx">
      {sheets.length > 1 && (
        <div className="file-viewer-xlsx-tabs" role="tablist">
          {sheets.map((s, idx) => (
            <button
              key={s.name + idx}
              role="tab"
              aria-selected={idx === active}
              className={`file-viewer-xlsx-tab${idx === active ? " active" : ""}`}
              onClick={() => setActive(idx)}
            >
              {s.name || `${t("sheet")} ${idx + 1}`}
            </button>
          ))}
        </div>
      )}
      <div
        className="file-viewer-xlsx-sheet"
        // sheet.html has been DOMPurify-sanitized at parse time.
        dangerouslySetInnerHTML={{ __html: sheet.html }}
      />
    </div>
  );
}

// ─── Shared helpers ───

function FallbackMessage({ message }: { message: string }) {
  return <div className="file-viewer-fallback-msg">{message}</div>;
}

function FallbackPanel({ message, download }: { message: string; download: ReactNode }) {
  return (
    <div className="file-viewer-fallback-panel">
      <div className="file-viewer-fallback-msg">{message}</div>
      {download}
    </div>
  );
}

export default FileViewerOverlay;
