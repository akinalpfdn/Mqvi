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
import { pickNative, supportsNativePicker, type PickKind } from "../../utils/nativePicker";

export function useComposerFiles(closePicker: () => void) {
  const { t } = useTranslation("chat");
  const { mode, channelId, serverId, addFilesRef } = useChatContext();
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  // Both selectors return a boolean, so the composer re-renders when encryption flips — not on
  // every unrelated DM-list or server-list update.
  // undefined = the channel list has not arrived yet, which is not the same as "not encrypted".
  const dmE2EE = useDMStore((s) => s.channels.find((ch) => ch.id === channelId)?.e2ee_enabled);
  // Same fallback as everywhere else: a tab opened before the server list loaded has no serverId,
  // and defaulting to "not encrypted" would hand an encrypted channel the 100MB cap.
  const activeServerId = useServerStore((s) => s.activeServerId);
  const channelE2EE = useServerStore(selectServerE2EE(serverId ?? activeServerId));
  const [files, setFiles] = useState<File[]>([]);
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

  // Every way a file enters the composer — drop zone, paste, picker, camera — funnels through here,
  // so the limit and the rejection notice cannot diverge between entry points.
  const acceptFiles = useCallback(
    (incoming: File[] | FileList) => {
      const { accepted, rejected } = validateFiles(incoming, attachmentLimit);
      notifyRejected(rejected, {
        reason: isEncrypted ? "e2eeSize" : "size",
        maxBytes: attachmentLimit,
      });
      if (accepted.length === 0) return;

      // Native callbacks and paste can finish in one frame. Apply the limit to
      // the latest selection without firing notifications inside a React updater.
      const room = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - current.current.length);
      if (accepted.length > room) {
        notifyRejected(accepted.slice(room), { reason: "count", max: MAX_ATTACHMENTS_PER_MESSAGE });
      }
      if (room) replace([...current.current, ...accepted.slice(0, room)]);
    },
    [attachmentLimit, isEncrypted, notifyRejected, replace]
  );

  useEffect(() => {
    addFilesRef.current = acceptFiles;
    return () => {
      addFilesRef.current = null;
    };
  }, [addFilesRef, acceptFiles]);

  // The one place that decides native-vs-web. Mobile picks through the platform so native code gets
  // a path it can open; everywhere else keeps the input elements above.
  function pickFrom(kind: PickKind, ref: React.RefObject<HTMLInputElement | null>) {
    closePicker();
    if (kind === "camera" && hasShotCamera()) {
      const maxFiles = MAX_ATTACHMENTS_PER_MESSAGE - files.length;
      if (maxFiles <= 0) return addToast("info", t("shotFull"));
      void useShotCameraStore.getState().open({ maxFiles, maxBytes: attachmentLimit }).then((shot) => {
        if (shot.files.length > 0) acceptFiles(shot.files);
        // The app's own camera does not open: the phone's, as before.
        if (shot.system) ref.current?.click();
      });
      return;
    }
    if (!supportsNativePicker(kind)) {
      ref.current?.click();
      return;
    }
    pickNative(kind, attachmentLimit, MAX_ATTACHMENTS_PER_MESSAGE - files.length)
      .then(({ files: picked, skipped, oversized }) => {
        if (picked.length > 0) acceptFiles(picked.map((entry) => entry.file));
        // Refused on the platform's reported size, so these never reached memory.
        notifyRejected(oversized, {
          reason: isEncrypted ? "e2eeSize" : "size",
          maxBytes: attachmentLimit,
        });
        // A file the platform would not hand over used to vanish with no explanation.
        if (skipped.length > 0) {
          addToast("error", t("attachPickPartial", { name: skipped[0], n: skipped.length }));
        }
      })
      .catch((err) => {
        console.error("[MessageInput] Native picker failed:", err);
        addToast("error", t("attachPickFailed"));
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

  function handleFileRemove(index: number) {
    replace(current.current.filter((_, i) => i !== index));
  }

  function clearSentFiles() {
    replace(current.current.filter((file) => !files.includes(file)));
  }

  return { files, clearSentFiles, acceptFiles, pickFrom, handlePaste, handleFileSelect, handleFileRemove };
}
