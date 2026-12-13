import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../hooks/useConfirm";
import { useConfirmStore } from "../../stores/confirmStore";
import { useSettingsStore, type SettingsTab } from "../../stores/settingsStore";
import { BackPriority, hasBackLayer } from "../../utils/backStack";
import MobilePage from "../layout/MobilePage";
import { isServerTab, usePhoneSettingsAccess } from "./phoneSettingsAccess";
import { PhoneSettingsNavigation } from "./phoneSettingsNavigation";
import { SETTINGS_TAB_LABEL_KEYS } from "./settingsTabs";
import SettingsNav from "./SettingsNav";

export default function PhoneSettingsPage({ tab, children }: { tab: SettingsTab; children: ReactNode }) {
  const { t } = useTranslation("settings");
  const { user, server, allowed } = usePhoneSettingsAccess();
  const openedAtTab = useSettingsStore((s) => s.openedAtTab);
  const closeSettings = useSettingsStore((s) => s.closeSettings);
  const [list, setList] = useState(!openedAtTab);
  const [owner] = useState({ user: user?.id, server: server?.id });
  const serverTab = isServerTab(tab);
  const authorized = !!user && owner.user === user.id &&
    (list || (allowed(tab) && (!serverTab || server?.id === owner.server)));
  const confirm = useConfirm();
  const page = useRef<HTMLDivElement>(null);
  const discardPrompt = useRef<ReturnType<typeof useConfirmStore.getState>["options"]>(null);
  useLayoutEffect(() => () => {
    const dialog = useConfirmStore.getState();
    if (discardPrompt.current && dialog.options === discardPrompt.current) dialog.cancel();
  }, [tab]);
  const [drafts] = useState(() => new Map<symbol, boolean>());
  const [details] = useState(() => new Set<() => void>());
  const back = useCallback(async () => {
    if (useConfirmStore.getState().options) return;
    const focused = document.activeElement;
    if (parseFloat(document.documentElement.style.getPropertyValue("--keyboard-inset")) > 0 &&
        focused instanceof HTMLElement && page.current?.contains(focused) &&
        focused.matches("input, textarea, [contenteditable=true]")) {
      focused.blur();
      return;
    }
    if (Array.from(drafts.values()).includes(true)) return;
    if (drafts.size) {
      const origin = page.current;
      const answer = confirm({ message: t("discardChangesQuestion"), danger: true,
        confirmLabel: t("discardChangesAction") });
      discardPrompt.current = useConfirmStore.getState().options;
      const ok = await answer;
      discardPrompt.current = null;
      if (!ok || !origin || page.current !== origin || !useSettingsStore.getState().isOpen) return;
    }
    const inner = Array.from(details).at(-1);
    if (inner) inner();
    else if (!openedAtTab && !list) setList(true);
    else closeSettings();
  }, [closeSettings, confirm, details, drafts, list, openedAtTab, t]);

  const navigation = useMemo(() => ({ drafts, details, back }), [drafts, details, back]);
  useLayoutEffect(() => {
    if (!authorized) closeSettings();
  }, [authorized, closeSettings]);

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !hasBackLayer(BackPriority.Layer)) void back();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [back]);

  if (!authorized) return null;
  const title = t(list ? "title" : SETTINGS_TAB_LABEL_KEYS[tab]);
  return (
    <div className="settings-overlay phone-settings" role="dialog" aria-modal="true" aria-label={title}>
      <MobilePage onBack={back} priority={BackPriority.Settings}>
        <div className="settings-panel" ref={page} key={list ? "menu" : tab}>
          <header className="settings-topbar">
            <button className="settings-topbar-btn phone-settings-back" onClick={back}
              data-tour="settings-menu" aria-label={t("common:back")}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg>
            </button>
            <h1 className="settings-topbar-title">{title}
              {!list && serverTab && <small>{server?.name}</small>}
            </h1>
          </header>
          {list ? <SettingsNav standalone onNavigate={() => setList(false)} /> :
            <PhoneSettingsNavigation.Provider value={navigation}>
              <div className="settings-content">{children}</div>
            </PhoneSettingsNavigation.Provider>}
        </div>
      </MobilePage>
    </div>
  );
}
