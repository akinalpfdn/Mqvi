import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChatContext } from "../../hooks/useChatContext";
import { useToastStore } from "../../stores/toastStore";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_E2EE_FILE_SIZE, MAX_FILE_SIZE } from "../../utils/constants";
import { useDMStore } from "../../stores/dmStore";
import { validateFiles } from "../../utils/fileValidation";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { useServerStore, selectServerE2EE } from "../../stores/serverStore";
import { hasShotCamera } from "../../native/shotCamera";
import { useShotCameraStore } from "../../stores/shotCameraStore";
import { supportsNativePicker, type PickKind } from "../../utils/nativePicker";
import { useNativePick } from "../../hooks/useNativePick";

export function useComposerFiles(closePicker: () => void) {
  const { t } = useTranslation("chat");
  const { mode, channelId, serverId, addFilesRef } = useChatContext();
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const pickNative = useNativePick();
  // Both selectors return a boolean, so the composer re-renders when encryption flips — not on
  // every unrelated DM-list or server-list update.
  // undefined = the channel list has not arrived yet, which is not the same as "not encrypted".
  const dmE2EE = useDMStore((s) => s.channels.find((ch) => ch.id === channelId)?.e2ee_enabled);
  // Same fallback as everywhere else: a tab opened before the server list loaded has no serverId,
  // and defaulting to "not encrypted" would hand an encrypted channel the 100MB cap.
  const activeServerId = useServerStore((s) => s.activeServerId);
  const channelE2EE = useServerStore(selectServerE2EE(serverId ?? activeServerId));
  const [files, setFiles] = useState<File[]>([]);
  /** Straight from the camera, to be looked at and worked on first. */
  const [taken, setTaken] = useState<File[] | null>(null);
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

  /** The files of `incoming` that the message still takes, beside `held` more. Says what it refused. */
  const admit = useCallback(
    (incoming: File[] | FileList, held = 0): File[] => {
      const { accepted, rejected } = validateFiles(incoming, attachmentLimit);
      notifyRejected(rejected, {
        reason: isEncrypted ? "e2eeSize" : "size",
        maxBytes: attachmentLimit,
      });
      if (accepted.length === 0) return [];

      // Native callbacks and paste can finish in one frame. Apply the limit to
      // the latest selection without firing notifications inside a React updater.
      const room = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - current.current.length - held);
      if (accepted.length > room) {
        notifyRejected(accepted.slice(room), { reason: "count", max: MAX_ATTACHMENTS_PER_MESSAGE });
      }
      return accepted.slice(0, room);
    },
    [attachmentLimit, isEncrypted, notifyRejected]
  );

  // Every way a file enters the composer — drop zone, paste, picker, camera — funnels through here,
  // so the limit and the rejection notice cannot diverge between entry points.
  /** Returns everything the composer holds after it. */
  const acceptFiles = useCallback(
    (incoming: File[] | FileList): File[] => {
      const admitted = admit(incoming);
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
  // a path it can open; everywhere else keeps the input elements of whoever asks.
  function bringIn(kind: PickKind, held: number, add: (files: File[]) => void, openInput: () => void) {
    const room = MAX_ATTACHMENTS_PER_MESSAGE - files.length - held;
    if (kind === "camera" && hasShotCamera()) {
      if (room <= 0) return addToast("info", t("shotFull"));
      void useShotCameraStore.getState().open({ maxFiles: room, maxBytes: attachmentLimit }).then((shot) => {
        if (shot.files.length > 0) add(shot.files);
        // The app's own camera does not open: the phone's, as before.
        if (shot.system) openInput();
      });
      return;
    }
    if (!supportsNativePicker(kind)) return openInput();
    void pickNative(kind, attachmentLimit, room).then((picked) => { if (picked.length > 0) add(picked); });
  }

  function pickFrom(kind: PickKind, ref: React.RefObject<HTMLInputElement | null>) {
    closePicker();
    bringIn(kind, 0, kind === "camera" ? setTaken : acceptFiles, () => ref.current?.click());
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

  function handleFileRemove(index: number) {
    replace(current.current.filter((_, i) => i !== index));
  }

  /** What was added meanwhile stays. */
  function clearSentFiles(sent: File[]) {
    replace(current.current.filter((file) => !sent.includes(file)));
  }

  /** What the photo editor works on, null while it is closed. */
  const photoEditor = taken && {
    files: taken,
    maxFiles: MAX_ATTACHMENTS_PER_MESSAGE - files.length,
    maxBytes: attachmentLimit,
    close: () => setTaken(null),
    addFromCamera: (held: number, add: (files: File[]) => void, openInput: () => void) => bringIn("camera", held, add, openInput),
    admit,
  };

  return { files, clearSentFiles, acceptFiles, pickFrom, photoEditor, handlePaste, handleFileSelect, handleFileRemove };
}
