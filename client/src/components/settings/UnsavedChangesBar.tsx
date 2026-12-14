/**
 * UnsavedChangesBar — appears only while there are unsaved changes, pinned to the top of the
 * settings pane so it is seen however far down the change was made (or however small the screen).
 */

import { useToastStore } from "../../stores/toastStore";
import { useState } from "react";
import { useSettingsDraft } from "./phoneSettingsNavigation";
import { useTranslation } from "react-i18next";

type UnsavedChangesBarProps = {
  hasChanges: boolean;
  isSaving?: boolean;
  /** Changes the user may not save (no permission): the bar still says so, the button is off. */
  canSave?: boolean;
  onSave: () => void | Promise<void>;
};

function UnsavedChangesBar({ hasChanges, isSaving = false, canSave = true, onSave }: UnsavedChangesBarProps) {
  const { t } = useTranslation("settings");

  // Role and member editors return a promise without exposing their own pending flag.
  const [pending, setPending] = useState(false);
  const busy = pending || isSaving;
  useSettingsDraft(hasChanges, busy);
  function save() {
    const task = onSave();
    if (!task) return;
    setPending(true);
    void task.catch(() => useToastStore.getState().addToast("error", t("settingsSaveError")))
      .finally(() => setPending(false));
  }
  if (!hasChanges && !busy) return null;

  return (
    <div className="unsaved-bar" role="status">
      <span className="unsaved-bar-text">{t("unsavedChanges")}</span>
      <button type="button" className="settings-btn" onClick={save} disabled={busy || !canSave}>
        {busy ? t("saveChanges") + "..." : t("saveChanges")}
      </button>
    </div>
  );
}

export default UnsavedChangesBar;
