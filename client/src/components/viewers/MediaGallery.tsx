import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBlockStore } from "../../stores/blockStore";
import { useFileViewerStore } from "../../stores/fileViewerStore";
import { useDMStore } from "../../stores/dmStore";
import { useChannelReadDenied } from "../../hooks/usePhoneChannelAccess";
import { useServerStore } from "../../stores/serverStore";
import { downloadGroupFile } from "../../api/groupChat";
import { acquireDecryptedFile } from "../../crypto/decryptedFile";
import { resolveAssetUrl } from "../../utils/constants";
import { messageFiles, type SourceMessage } from "../chat/sharedItems";
import { OpenMedia, PhotoSources, type GalleryEntry } from "./mediaContext";
import { OverlayShell } from "./FileViewerOverlay";

type Props = {
  messages: SourceMessage[];
  confirmed?: Set<string>;
  onJump: (messageId: string) => void;
  mode: "dm" | "channel" | "voice" | "group";
  channelId: string;
  serverId?: string;
};

// Each mounted conversation (including each split pane) owns its viewer. No message bodies,
// signed URLs or encryption keys are copied to the global viewer store.
export default function MediaGallery({ children, ...props }: Props & { children: ReactNode }) {
  const [source] = useState(() => Symbol());
  const [photos] = useState(() => new Map<string, HTMLImageElement>());
  const id = useFileViewerStore((s) => s.item?.gallery?.source === source ? s.item.gallery.id : undefined);
  const open = useCallback((id: string, filename: string, mime: string) => {
    useFileViewerStore.getState().open({ gallery: { source, id }, filename, mime, src: "", size: null });
  }, [source]);
  const close = useCallback(() => {
    const store = useFileViewerStore.getState();
    if (store.item?.gallery?.source === source) store.close();
  }, [source]);
  useLayoutEffect(() => close, [close]);

  return <PhotoSources.Provider value={photos}><OpenMedia.Provider value={open}>
    {children}
    {id && <ActiveGallery {...props} id={id} close={close} open={open} />}
  </OpenMedia.Provider></PhotoSources.Provider>;
}

function ActiveGallery({ messages, confirmed, mode, channelId, serverId, onJump, id, close, open }: Props & {
  id: string;
  close: () => void;
  open: (id: string, name: string, mime: string) => void;
}) {
  const known = useBlockStore((s) => s.hasLoaded);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const activeServer = useServerStore((s) => s.activeServerId);
  const denied = useChannelReadDenied(mode === "dm" || mode === "group" ? undefined : channelId, serverId ?? activeServer ?? undefined);
  const peer = useDMStore((s) => mode === "dm" ? s.channels.find((ch) => ch.id === channelId)?.other_user : undefined);
  const entries = useMemo(() => {
    const rows: GalleryEntry[] = [];
    const hidden = new Set(blocked);
    for (const message of messages) {
      if ((confirmed && !confirmed.has(message.id)) || message.author?.deleted_at ||
          hidden.has(message.user_id) || message.message_type === "call") continue;
      for (const file of messageFiles(message, true)) rows.push({ ...file, messageId: message.id });
    }
    return rows;
  }, [messages, confirmed, blocked]);
  const index = entries.findIndex((entry) => entry.attachment.id === id);
  const entry = entries[index];
  const unavailable = !known || !entry || denied || (mode === "dm" && (!peer || peer.deleted_at || blocked.includes(peer.id)));
  useLayoutEffect(() => {
    if (unavailable) close();
  }, [unavailable, close]);
  if (unavailable) return null;

  function select(next: number) {
    const target = entries[next];
    if (!target || next === index) return;
    open(target.attachment.id, target.name, target.mime);
  }
  function jump() {
    close();
    onJump(entry.messageId);
  }

  return createPortal(<SelectedMedia entries={entries} index={index} select={select} jump={jump} close={close} />, document.body);
}

function SelectedMedia({ entries, index, select, jump, close }: {
  entries: GalleryEntry[]; index: number; select: (index: number) => void; jump: () => void; close: () => void;
}) {
  const { attachment, fileMeta, name, mime } = entries[index];
  const [attempt, setAttempt] = useState(0);
  // A → B → A before B finishes must not reuse A's already-revoked blob.
  const request = useMemo(() => ({ source: resolveAssetUrl(attachment.file_url), fileMeta, attempt, id: attachment.id }),
    [attachment.file_url, attachment.id, fileMeta, attempt]);
  const [result, setResult] = useState<{ request: typeof request; url: string | null }>();
  const valid = result?.request === request;
  const groupPath = attachment.file_url.startsWith("/api/files/group-dm/") ? attachment.file_url : "";
  const src = !fileMeta && !groupPath ? request.source : valid ? result.url ?? "" : "";

  useEffect(() => {
    const { source, fileMeta } = request;
    if (groupPath) {
      const controller = new AbortController();
      let url = "";
      void downloadGroupFile(groupPath, controller.signal).then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setResult({ request, url });
      }, () => {
        if (!controller.signal.aborted) setResult({ request, url: null });
      });
      return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }
    if (!fileMeta) return;
    let active = true;
    const file = acquireDecryptedFile(source, fileMeta);
    void file.url.then((url) => {
      if (active) setResult({ request, url });
    }, () => {
      if (active) setResult({ request, url: null });
    });
    return () => { active = false; file.release(); };
  }, [request, groupPath]);

  return <OverlayShell onClose={close}
    item={{ src, filename: name, mime, size: fileMeta?.originalSize ?? attachment.file_size }}
    gallery={{ entries, index, select, jump, error: valid && result.url === null, retry: () => setAttempt(attempt + 1) }} />;
}
