import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatContext } from "../../hooks/useChatContext";
import { useToastStore } from "../../stores/toastStore";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_E2EE_FILE_SIZE, MAX_FILE_SIZE } from "../../utils/constants";
import { useDMStore } from "../../stores/dmStore";
import { pickLimit, tooLargeNotices } from "../../utils/fileLimits";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { useServerStore, selectServerE2EE } from "../../stores/serverStore";
import { discardVideos, type Media } from "../../native/videoEdit";
import { hasShotCamera } from "../../native/shotCamera";
import { useAuthStore } from "../../stores/authStore";
import { usePhotoSessionStore } from "../../stores/photoSessionStore";
import { useShot } from "../../hooks/useShot";
import { releaseNativeFile, supportsNativePicker, type PickKind } from "../../utils/nativePicker";
import { useNativePick } from "../../hooks/useNativePick";

/** `conversation` names it in photoSessionStore. */
export function useComposerFiles(conversation: string, closePicker: () => void) {
  const { t } = useTranslation("chat");
  const { mode, channelId, serverId, addFilesRef } = useChatContext();
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const pickNative = useNativePick();
  const owner = useAuthStore((s) => s.user?.id);
  // Both selectors return a boolean, so the composer re-renders when encryption flips — not on
  // every unrelated DM-list or server-list update.
  // undefined = the channel list has not arrived yet, which is not the same as "not encrypted".
  const dmE2EE = useDMStore((s) => s.channels.find((ch) => ch.id === channelId)?.e2ee_enabled);
  // Same fallback as everywhere else: a tab opened before the server list loaded has no serverId,
  // and defaulting to "not encrypted" would hand an encrypted channel the 100MB cap.
  const activeServerId = useServerStore((s) => s.activeServerId);
  const channelE2EE = useServerStore(selectServerE2EE(serverId ?? activeServerId));
  const [files, setFiles] = useState<File[]>([]);
  /** From the camera or the gallery, to be looked at and worked on first. */
  const inEditor = usePhotoSessionStore((s) => s.sessions[conversation]?.items.length ?? 0);
  const openShot = useShot();
  const current = useRef<File[]>([]);
  const replace = useCallback((next: File[]) => {
    current.current = next;
    setFiles(next);
  }, []);

  // Encryption buffers the whole file plus its ciphertext in memory, so an encrypted conversation
  // takes a smaller cap than the transport allows. An unknown server state assumes encrypted: the
  // tighter cap is the safe guess, and the send itself refuses until the state is known.
  const isEncrypted =
    mode === "dm" ? (dmE2EE ?? true) : mode === "channel" ? (channelE2EE ?? true) : false;
  const attachmentLimit = isEncrypted ? MAX_E2EE_FILE_SIZE : MAX_FILE_SIZE;
  const limit = useMemo(() => ({ maxBytes: attachmentLimit, isEncrypted }), [attachmentLimit, isEncrypted]);

  /** The files of `incoming` that a message with this much room takes. The editor's may be larger. Says what it refused. */
  const fit = useCallback(
    <T extends Media>(incoming: T[], left: number, isForEditor = false): T[] => {
      const limitOf = (one: T) => (one instanceof File ? pickLimit(one.type, limit, isForEditor) : null);
      const isTooLarge = (one: T) => one.size > (limitOf(one)?.maxBytes ?? Infinity);
      const accepted = incoming.filter((one) => !isTooLarge(one));
      const tooLarge = incoming.filter(isTooLarge).map((one) => ({ name: one.name, limit: limitOf(one) ?? limit }));
      for (const { files, rejection } of tooLargeNotices(tooLarge)) notifyRejected(files, rejection);
      if (accepted.length === 0) return [];

      const room = Math.max(0, left);
      if (accepted.length > room) {
        notifyRejected(accepted.slice(room), { reason: "count", max: MAX_ATTACHMENTS_PER_MESSAGE });
      }
      return accepted.slice(0, room);
    },
    [limit, notifyRejected]
  );

  // Native callbacks and paste can finish in one frame. Apply the limit to the latest selection without firing notifications
  // inside a React updater.
  /** Those that go beside what is here and `held` more. */
  const admit = useCallback(
    <T extends Media>(incoming: T[], held = 0, isForEditor = false) =>
      fit(incoming, MAX_ATTACHMENTS_PER_MESSAGE - current.current.length - held, isForEditor),
    [fit]
  );

  // Every way a file enters the composer — drop zone, paste, picker, camera — funnels through here,
  // so the limit and the rejection notice cannot diverge between entry points.
  /** Returns everything the composer holds after it. */
  const acceptFiles = useCallback(
    (incoming: File[] | FileList): File[] => {
      const all = Array.from(incoming);
      const admitted = admit(all);
      for (const file of all) if (!admitted.includes(file)) releaseNativeFile(file);
      if (admitted.length) replace([...current.current, ...admitted]);
      return current.current;
    },
    [admit, replace]
  );

  useEffect(() => {
    addFilesRef.current = acceptFiles;
    return () => {
      addFilesRef.current = null;
    };
  }, [addFilesRef, acceptFiles]);

  // The one place that decides native-vs-web. Mobile picks through the platform so native code gets
  // a path it can open; everywhere else keeps the input elements.
  function pickFrom(kind: PickKind, ref: React.RefObject<HTMLInputElement | null>) {
    closePicker();
    const openInput = () => ref.current?.click();
    if (kind === "camera") return openCamera(files.length, openEditor, openInput);
    if (!supportsNativePicker(kind)) return openInput();
    const room = MAX_ATTACHMENTS_PER_MESSAGE - files.length;
    if (room <= 0) return addToast("info", t("shotFull"));
    const isForEditor = kind !== "files";
    void pickNative(kind, room, limit, isForEditor).then((picked) => {
      if (isForEditor) openEditor(picked);
      else acceptFiles(picked.filter((one) => one instanceof File));
    });
  }

  /** Of this conversation, also when the user is in another one by then. */
  function openEditor(media: Media[]) {
    if (useAuthStore.getState().user?.id === owner) usePhotoSessionStore.getState().add(conversation, media);
    else discardVideos(media);
  }

  /** For more beside the `held` files. `openInput` where only the page itself can ask for the phone's own camera. */
  function openCamera(held: number, add: (media: Media[]) => void, openInput: () => void) {
    if (!hasShotCamera()) return openInput();
    const room = MAX_ATTACHMENTS_PER_MESSAGE - held;
    if (room <= 0) return addToast("info", t("shotFull"));
    void openShot({ maxFiles: room, ...limit }).then((shot) => {
      if (shot.files.length > 0) add(shot.files);
      // The app's own camera does not open: the phone's, as before.
      if (shot.system) openInput();
    });
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;

    const pastedFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }

    if (pastedFiles.length > 0) {
      e.preventDefault();
      acceptFiles(pastedFiles);
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    if (!e.target.files) return;

    acceptFiles(e.target.files);
    e.target.value = "";
  }

  /** What a browser's gallery or camera brought: to the editor, as in the app. */
  function handlePictureSelect(e: React.ChangeEvent<HTMLInputElement>) {
    openEditor(admit(Array.from(e.target.files ?? []), 0, true));
    e.target.value = "";
  }

  function handleFileRemove(index: number) {
    const gone = current.current[index];
    if (gone) releaseNativeFile(gone);
    replace(current.current.filter((_, i) => i !== index));
  }

  // What the user leaves behind here is not sent any more.
  useEffect(() => () => current.current.forEach(releaseNativeFile), []);

  /** They belong to a send from now on. */
  function handOver(sent: File[]) {
    replace(current.current.filter((file) => !sent.includes(file)));
  }

  /** For what comes back from a send: more than a message takes rather than fewer than there were. */
  function rearrange(by: (now: File[]) => File[]) {
    replace(by(current.current));
  }

  /**
   * What goes out with the editor's photos. Files can come back under the editor from a send that failed, where nobody can
   * take them away: when both are too many for one message, the photos go alone.
   */
  const besidePhotos = files.length + inEditor > MAX_ATTACHMENTS_PER_MESSAGE ? [] : files;
  const editorRoom = MAX_ATTACHMENTS_PER_MESSAGE - besidePhotos.length;
  /** What the photo editor works on, null while it is closed. */
  const photoEditor = inEditor > 0 && {
    maxFiles: editorRoom,
    maxBytes: attachmentLimit,
    openCamera: (held: number, add: (media: Media[]) => void, openInput: () => void) => openCamera(besidePhotos.length + held, add, openInput),
    admit: (media: Media[], held: number) => fit(media, editorRoom - held, true),
  };

  return { files, besidePhotos, fit, handOver, rearrange, acceptFiles, pickFrom, photoEditor, handlePaste, handleFileSelect, handlePictureSelect, handleFileRemove };
}
