/** ProfileSettings — User profile settings tab. */

import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import * as profileApi from "../../api/profile";
import { changeLanguage, resolveLanguage } from "../../i18n";
import AvatarUpload from "./AvatarUpload";
import LanguageSelector from "./LanguageSelector";
import SettingsSwitch from "./SettingsSwitch";
import StorageUsageBar from "./StorageUsage";
import UnsavedChangesBar from "./UnsavedChangesBar";

function ProfileSettings() {
  const { t } = useTranslation("settings");
  const { i18n } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const addToast = useToastStore((s) => s.addToast);

  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.display_name ?? "");
  const [customStatus, setCustomStatus] = useState(user?.custom_status ?? "");
  // `??` lets the empty string through, and an account created before the language was
  // persisted has exactly that — the picker then matches no option and silently shows the
  // first one, so a Turkish UI reads "English". Fall back to what is actually on screen.
  const storedLanguage = user?.language || resolveLanguage(i18n.language);

  const [pendingLanguage, setPendingLanguage] = useState(storedLanguage);
  const [pendingDMPrivacy, setPendingDMPrivacy] = useState(user?.dm_privacy ?? "message_request");
  const [pendingReceipts, setPendingReceipts] = useState(user?.read_receipts ?? true);
  const [pendingSuggested, setPendingSuggested] = useState(user?.can_be_suggested ?? true);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const prevPreviewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    setUsername(user?.username ?? "");
    setDisplayName(user?.display_name ?? "");
    setCustomStatus(user?.custom_status ?? "");
    setPendingLanguage(storedLanguage);
    setPendingDMPrivacy(user?.dm_privacy ?? "message_request");
    setPendingReceipts(user?.read_receipts ?? true);
    setPendingSuggested(user?.can_be_suggested ?? true);
    setPendingAvatarFile(null);
    if (prevPreviewUrlRef.current) {
      URL.revokeObjectURL(prevPreviewUrlRef.current);
      prevPreviewUrlRef.current = null;
    }
    setAvatarPreviewUrl(null);
  }, [user?.id, user?.username, user?.display_name, user?.custom_status, storedLanguage, user?.dm_privacy, user?.read_receipts, user?.can_be_suggested]);

  useEffect(() => {
    return () => {
      if (prevPreviewUrlRef.current) {
        URL.revokeObjectURL(prevPreviewUrlRef.current);
      }
    };
  }, []);

  const hasChanges =
    username !== (user?.username ?? "") ||
    displayName !== (user?.display_name ?? "") ||
    customStatus !== (user?.custom_status ?? "") ||
    pendingAvatarFile !== null ||
    pendingLanguage !== storedLanguage ||
    pendingDMPrivacy !== (user?.dm_privacy ?? "message_request") ||
    pendingReceipts !== (user?.read_receipts ?? true) ||
    pendingSuggested !== (user?.can_be_suggested ?? true);

  async function handleAvatarSelect(file: File) {
    if (prevPreviewUrlRef.current) {
      URL.revokeObjectURL(prevPreviewUrlRef.current);
    }
    const previewUrl = URL.createObjectURL(file);
    prevPreviewUrlRef.current = previewUrl;
    setPendingAvatarFile(file);
    setAvatarPreviewUrl(previewUrl);
  }

  function handleLanguageChange(language: string) {
    setPendingLanguage(language);
  }

  async function handleSave() {
    if (!hasChanges || isSaving) return;

    setIsSaving(true);
    try {
      if (pendingAvatarFile) {
        const avatarRes = await profileApi.uploadAvatar(pendingAvatarFile);
        if (useAuthStore.getState().user?.id !== user?.id) return;
        if (avatarRes.success && avatarRes.data) {
          // Upload and profile edits are separate writes. Keep edits available if the second fails.
          setPendingAvatarFile(null);
          if (prevPreviewUrlRef.current) URL.revokeObjectURL(prevPreviewUrlRef.current);
          prevPreviewUrlRef.current = null;
          setAvatarPreviewUrl(null);
          updateUser({ avatar_url: avatarRes.data.avatar_url });
        } else {
          addToast("error", avatarRes.error ?? t("avatarUploadError"));
          setIsSaving(false);
          return;
        }
      }

      const profileChanged =
        username !== (user?.username ?? "") ||
        displayName !== (user?.display_name ?? "") ||
        customStatus !== (user?.custom_status ?? "") ||
        pendingLanguage !== storedLanguage ||
        pendingDMPrivacy !== (user?.dm_privacy ?? "message_request") ||
        pendingReceipts !== (user?.read_receipts ?? true) ||
        pendingSuggested !== (user?.can_be_suggested ?? true);

      if (profileChanged) {
        const res = await profileApi.updateProfile({
          ...(username !== (user?.username ?? "") ? { username } : {}),
          display_name: displayName,
          custom_status: customStatus,
          language: pendingLanguage,
          dm_privacy: pendingDMPrivacy,
          ...(pendingReceipts !== (user?.read_receipts ?? true) ? { read_receipts: pendingReceipts } : {}),
          ...(pendingSuggested !== (user?.can_be_suggested ?? true) ? { can_be_suggested: pendingSuggested } : {}),
        });

        if (useAuthStore.getState().user?.id !== user?.id) return;
        if (res.success && res.data) {
          if (pendingLanguage !== storedLanguage) {
            changeLanguage(resolveLanguage(pendingLanguage));
          }
          updateUser({
            username: res.data.username,
            display_name: res.data.display_name,
            custom_status: res.data.custom_status,
            language: pendingLanguage,
            dm_privacy: pendingDMPrivacy,
            read_receipts: pendingReceipts,
            ...(user?.can_be_suggested !== undefined ? { can_be_suggested: pendingSuggested } : {}),
          });
        } else {
          addToast("error", res.error ?? t("profileSaveError"));
          setIsSaving(false);
          return;
        }
      }

      addToast("success", t("profileSaved"));
    } catch {
      addToast("error", t("profileSaveError"));
    } finally {
      setIsSaving(false);
    }
  }

  if (!user) return null;

  return (
    <div className="settings-section">
      <UnsavedChangesBar hasChanges={hasChanges} isSaving={isSaving} onSave={handleSave} />
      <h2 className="settings-section-title">{t("profile")}</h2>

      {/* Avatar upload */}
      <AvatarUpload
        currentUrl={user.avatar_url}
        previewUrl={avatarPreviewUrl}
        fallbackText={user.display_name ?? user.username}
        onUpload={handleAvatarSelect}
        tour="avatar"
      />

      {/* Username */}
      <div className="settings-field">
        <label htmlFor="username" className="settings-label">
          {t("username")}
        </label>
        <input
          id="username"
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))}
          placeholder={t("usernamePlaceholder")}
          maxLength={32}
          className="settings-input"
        />
        <span className="settings-field-hint">{t("usernameHint")}</span>
      </div>

      {/* Display Name */}
      <div className="settings-field">
        <label htmlFor="displayName" className="settings-label">
          {t("displayName")}
        </label>
        <input
          id="displayName"
          type="text"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder={t("displayNamePlaceholder")}
          maxLength={32}
          className="settings-input"
        />
      </div>

      {/* Custom Status */}
      <div className="settings-field">
        <label htmlFor="customStatus" className="settings-label">
          {t("customStatus")}
        </label>
        <input
          id="customStatus"
          type="text"
          value={customStatus}
          onChange={(e) => setCustomStatus(e.target.value)}
          placeholder={t("customStatusPlaceholder")}
          maxLength={128}
          className="settings-input"
        />
      </div>

      {/* Language */}
      <LanguageSelector
        currentLanguage={pendingLanguage}
        onChange={handleLanguageChange}
      />

      {/* DM Privacy */}
      <div className="settings-field">
        <label htmlFor="dmPrivacy" className="settings-label">
          {t("dmPrivacy")}
        </label>
        <select
          id="dmPrivacy"
          value={pendingDMPrivacy}
          onChange={(e) => setPendingDMPrivacy(e.target.value as "everyone" | "message_request" | "friends_only")}
          className="settings-input"
        >
          <option value="everyone">{t("dmPrivacyEveryone")}</option>
          <option value="message_request">{t("dmPrivacyMessageRequest")}</option>
          <option value="friends_only">{t("dmPrivacyFriendsOnly")}</option>
        </select>
        <span className="settings-field-hint">{t("dmPrivacyHint")}</span>
      </div>

      <SettingsSwitch label={t("readReceipts")} hint={t("readReceiptsHint")} on={pendingReceipts} onChange={setPendingReceipts} />
      {/* A server that does not know the setting would drop it silently. */}
      {user.can_be_suggested !== undefined && (
        <SettingsSwitch label={t("canBeSuggested")} hint={t("canBeSuggestedHint")} on={pendingSuggested} onChange={setPendingSuggested} />
      )}

      {/* Separator */}
      <div className="settings-separator" />

      {/* Storage Usage */}
      <StorageUsageBar />
    </div>
  );
}

export default ProfileSettings;
