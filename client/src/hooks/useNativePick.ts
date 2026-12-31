import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { Media } from "../native/videoEdit";
import { useToastStore } from "../stores/toastStore";
import { tooLargeNotices, type FileLimit } from "../utils/fileLimits";
import { pickNative, type PickKind } from "../utils/nativePicker";
import { useFileRejectionNotice } from "./useFileRejectionNotice";

/** Opens the phone's own picker and says what it could not bring. Empty when nothing was picked. */
export function useNativePick() {
  const { t } = useTranslation("chat");
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();

  /** `isWorkedOn`: photos may be larger than the limit, and videos stay on the phone. Else all are files. */
  return useCallback(async (kind: PickKind, room: number, limit: FileLimit, isWorkedOn = false): Promise<Media[]> => {
    try {
      const { media, skipped, oversized, surplus } = await pickNative(kind, room, limit, isWorkedOn);
      // Refused on the platform's reported size, so these never reached memory.
      for (const { files, rejection } of tooLargeNotices(oversized)) notifyRejected(files, rejection);
      notifyRejected(surplus, { reason: "room", max: room });
      // A file the platform would not hand over used to vanish with no explanation.
      if (skipped.length > 0) addToast("error", t("attachPickPartial", { name: skipped[0], n: skipped.length }));
      return media;
    } catch (err) {
      console.error("[nativePick] the phone's picker failed:", err);
      addToast("error", t("attachPickFailed"));
      return [];
    }
  }, [addToast, notifyRejected, t]);
}
