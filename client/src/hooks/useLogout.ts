import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../stores/authStore";
import { useOutboxStore } from "../stores/outboxStore";
import { useConfirm } from "./useConfirm";

/**
 * Logging out drops any voice call, stops notifications and deletes messages that have not been
 * sent yet — too much to hand to a stray click, and both entry points sit next to
 * something people use often.
 */
export function useLogout(): () => Promise<void> {
  const { t } = useTranslation("settings");
  const confirm = useConfirm();
  const logout = useAuthStore((s) => s.logout);

  return useCallback(async () => {
    const unsent = Object.values(useOutboxStore.getState().pendingByConversation).flat().length;
    const warning = unsent > 0 ? `${t("logOutUnsent", { count: unsent })} ` : "";
    const ok = await confirm({
      title: t("logOut"),
      message: warning + t("logOutConfirm"),
      confirmLabel: t("logOut"),
      danger: true,
    });
    if (ok) await logout();
  }, [confirm, logout, t]);
}
