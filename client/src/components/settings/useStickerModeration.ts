import { useTranslation } from "react-i18next";
import { getReportedStickerUsage, purgeSticker, removeReportedSticker, restoreSticker } from "../../api/admin";
import { useConfirm } from "../../hooks/useConfirm";
import { useToastStore } from "../../stores/toastStore";
import type { APIResponse } from "../../types";

/** What an admin does to a sticker. Each asks first and says how it went; each resolves to whether what is shown is out of date. */
export function useStickerModeration() {
  const { t } = useTranslation("settings");
  const confirm = useConfirm();

  const tell = (kind: "success" | "error", key: string) => useToastStore.getState().addToast(kind, t(key));

  function finish(res: APIResponse<unknown>, done: string, failed: string): boolean {
    // Unknown by now: another admin put it back or deleted it first.
    const isSettled = res.httpStatus === 404;
    if (res.success) tell("success", done);
    else tell("error", res.code === "sticker_file_gone" ? "platformStickerFileGone" : isSettled ? "platformStickerSettled" : failed);
    return res.success || isSettled;
  }

  return {
    remove: async (reportId: string): Promise<boolean> => {
      const usage = await getReportedStickerUsage(reportId);
      if (!usage.success || !usage.data) {
        tell("error", "platformStickerRemoveError");
        return false;
      }
      const reach = [
        t("platformStickerKeptBy", { count: usage.data.kept_by }), t("platformStickerInMessages", { count: usage.data.messages }),
      ].join(" ");
      const isSure = await confirm({
        title: t("platformStickerRemove"), message: `${reach} ${t("platformStickerRemoveConfirm")}`,
        confirmLabel: t("platformStickerRemoveButton"), danger: true,
      });
      return isSure && finish(await removeReportedSticker(reportId), "platformStickerRemoved", "platformStickerRemoveError");
    },

    restore: async (stickerId: string): Promise<boolean> => {
      const isSure = await confirm({
        title: t("platformStickerRestore"), message: t("platformStickerRestoreConfirm"), confirmLabel: t("platformStickerRestore"),
      });
      return isSure && finish(await restoreSticker(stickerId), "platformStickerRestored", "platformStickerRestoreError");
    },

    purge: async (stickerId: string): Promise<boolean> => {
      const isSure = await confirm({
        title: t("platformStickerPurge"), message: t("platformStickerPurgeConfirm"), confirmLabel: t("platformStickerPurge"), danger: true,
      });
      return isSure && finish(await purgeSticker(stickerId), "platformStickerPurged", "platformStickerPurgeError");
    },
  };
}
