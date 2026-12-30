import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { PhoneVideo } from "../native/videoEdit";
import { useToastStore } from "../stores/toastStore";
import { MAX_FILE_SIZE } from "../utils/constants";
import { pickNative, type PickKind } from "../utils/nativePicker";
import { useFileRejectionNotice } from "./useFileRejectionNotice";

/** Opens the phone's own picker and says what it could not bring. Empty when nothing was picked. */
export function useNativePick() {
  const { t } = useTranslation("chat");
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();

  /** `keepVideos` for whoever works on them: they stay on the phone, however large they are. */
  return useCallback(async (kind: PickKind, maxBytes: number, room: number, keepVideos = false): Promise<{ files: File[]; videos: PhoneVideo[] }> => {
    try {
      const { files, videos, skipped, oversized } = await pickNative(kind, maxBytes, room, keepVideos);
      // Refused on the platform's reported size, so these never reached memory.
      notifyRejected(oversized, { reason: maxBytes < MAX_FILE_SIZE ? "e2eeSize" : "size", maxBytes });
      // A file the platform would not hand over used to vanish with no explanation.
      if (skipped.length > 0) addToast("error", t("attachPickPartial", { name: skipped[0], n: skipped.length }));
      return { files: files.map((entry) => entry.file), videos };
    } catch (err) {
      console.error("[nativePick] the phone's picker failed:", err);
      addToast("error", t("attachPickFailed"));
      return { files: [], videos: [] };
    }
  }, [addToast, notifyRejected, t]);
}
