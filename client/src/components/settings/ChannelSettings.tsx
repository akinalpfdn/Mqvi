/** ChannelSettings — Channel and category management (two-tab panel). */

import { useSettingsDraft } from "./phoneSettingsNavigation";
import { useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useChannelStore } from "../../stores/channelStore";
import { useToastStore } from "../../stores/toastStore";
import { useConfirm } from "../../hooks/useConfirm";
import ChannelPermissionEditor from "./ChannelPermissionEditor";
import SettingsDetailBack from "./SettingsDetailBack";
import CreateChannelModal from "../channels/CreateChannelModal";
import EmojiPicker from "../shared/EmojiPicker";
import type { Channel, Category } from "../../types";

type SettingsTab = "channels" | "categories";

function ChannelSettings() {
  const { t } = useTranslation("channels");
  const { t: tSettings } = useTranslation("settings");
  const categories = useChannelStore((s) => s.categories);
  const updateChannel = useChannelStore((s) => s.updateChannel);
  const deleteChannel = useChannelStore((s) => s.deleteChannel);
  const updateCategory = useChannelStore((s) => s.updateCategory);
  const deleteCategory = useChannelStore((s) => s.deleteCategory);
  const addToast = useToastStore((s) => s.addToast);
  const confirm = useConfirm();

  // ─── Tab State ───
  const [activeTab, setActiveTab] = useState<SettingsTab>("channels");

  // Flatten all channels
  const allChannels = categories
    .flatMap((cg) => cg.channels)
    .sort((a, b) => a.position - b.position);

  // Real categories (excluding uncategorized)
  const realCategories = categories
    .filter((cg) => cg.category.id !== "")
    .map((cg) => cg.category);

  // ─── Channels Tab State ───
  const [channelId, setChannelId] = useState<string | null>(null);
  const selectedChannel = allChannels.find((ch) => ch.id === channelId);
  function setSelectedChannel(channel: Channel | null) {
    setChannelId(channel?.id ?? null);
    setEditName(null);
    setEditCategoryId(null);
    setShowChEmojiPicker(false);
  }

  // ─── Create Modal State ───
  const [showCreateModal, setShowCreateModal] = useState(false);

  // ─── Channel Rename State ───
  const [nameDraft, setEditName] = useState<string | null>(null);
  const editName = nameDraft ?? selectedChannel?.name ?? "";
  const [isSavingName, setIsSavingName] = useState(false);

  // ─── Channel Category State ───
  const [categoryDraft, setEditCategoryId] = useState<string | null>(null);
  const editCategoryId = categoryDraft ?? selectedChannel?.category_id ?? "";
  const [isSavingCategory, setIsSavingCategory] = useState(false);

  // ─── Emoji picker state ───
  const [showChEmojiPicker, setShowChEmojiPicker] = useState(false);
  const chEmojiButtonRef = useRef<HTMLButtonElement>(null);
  const [showCatEmojiPicker, setShowCatEmojiPicker] = useState(false);
  const catEmojiButtonRef = useRef<HTMLButtonElement>(null);

  // ─── Categories Tab State ───
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const selectedCategory = realCategories.find((cat) => cat.id === categoryId);
  const [catDraft, setEditCatName] = useState<string | null>(null);
  const editCatName = catDraft ?? selectedCategory?.name ?? "";
  const [isSavingCatName, setIsSavingCatName] = useState(false);
  function setSelectedCategory(category: Category | null) {
    setCategoryId(category?.id ?? null);
    setEditCatName(null);
    setShowCatEmojiPicker(false);
  }

  // ─── Channel Handlers ───

  async function handleDeleteChannel(channelId: string, channelName: string) {
    const ok = await confirm({
      message: t("deleteConfirm", { name: channelName }),
      confirmLabel: t("deleteChannel"),
      danger: true,
    });
    if (!ok) return;

    if (await deleteChannel(channelId)) {
      addToast("success", t("channelDeleted"));
      if (selectedChannel?.id === channelId) setSelectedChannel(null);
    } else {
      addToast("error", t("channelDeleteError"));
    }
  }

  async function handleRenameChannel() {
    if (!selectedChannel || isSavingName) return;
    const trimmed = editName.trim();
    if (!trimmed || trimmed === selectedChannel.name) return;

    setIsSavingName(true);
    if (await updateChannel(selectedChannel.id, { name: trimmed })) {
      setEditName((draft) => draft === nameDraft ? null : draft);
      addToast("success", t("channelUpdated"));
    } else {
      addToast("error", t("channelUpdateError"));
    }
    setIsSavingName(false);
  }

  async function handleChangeCategory(newCategoryId: string) {
    if (!selectedChannel) return;
    const currentCatId = selectedChannel.category_id ?? "";
    if (newCategoryId === currentCatId) return;

    setEditCategoryId(newCategoryId);
    setIsSavingCategory(true);
    if (await updateChannel(selectedChannel.id, { category_id: newCategoryId })) {
      addToast("success", t("channelUpdated"));
    } else {
      addToast("error", t("channelUpdateError"));
    }
    setEditCategoryId(null);
    setIsSavingCategory(false);
  }

  const channelNameChanged = selectedChannel
    ? editName.trim() !== selectedChannel.name
    : false;

  // ─── Category Handlers ───

  async function handleDeleteCategory(catId: string, catName: string) {
    const ok = await confirm({
      message: t("deleteCategoryConfirm", { name: catName }),
      confirmLabel: t("deleteCategory"),
      danger: true,
    });
    if (!ok) return;

    if (await deleteCategory(catId)) {
      addToast("success", t("categoryDeleted"));
      if (selectedCategory?.id === catId) setSelectedCategory(null);
    } else {
      addToast("error", t("categoryDeleteError"));
    }
  }

  async function handleRenameCategory() {
    if (!selectedCategory || isSavingCatName) return;
    const trimmed = editCatName.trim();
    if (!trimmed || trimmed === selectedCategory.name) return;

    setIsSavingCatName(true);
    if (await updateCategory(selectedCategory.id, { name: trimmed })) {
      setEditCatName((draft) => draft === catDraft ? null : draft);
      addToast("success", t("categoryUpdated"));
    } else {
      addToast("error", t("categoryUpdateError"));
    }
    setIsSavingCatName(false);
  }

  const catNameChanged = selectedCategory
    ? editCatName.trim() !== selectedCategory.name
    : false;

  const hasSelection = activeTab === "channels" ? !!selectedChannel : !!selectedCategory;
  useSettingsDraft(activeTab === "channels" ? channelNameChanged : catNameChanged,
    isSavingName || isSavingCategory || isSavingCatName);

  function clearSelection() {
    if (activeTab === "channels") setSelectedChannel(null);
    else setSelectedCategory(null);
  }

  return (
    <div
      className={`channel-settings-wrapper settings-drilldown${hasSelection ? " has-selection" : ""}`}
    >
      {/* Left Panel */}
      <div className="role-list">
        {/* Tab toggle */}
        <div className="channel-settings-tabs">
          <button
            className={`channel-settings-tab${activeTab === "channels" ? " active" : ""}`}
            onClick={() => setActiveTab("channels")}
          >
            {t("tabChannels")}
          </button>
          <button
            className={`channel-settings-tab${activeTab === "categories" ? " active" : ""}`}
            onClick={() => setActiveTab("categories")}
          >
            {t("tabCategories")}
          </button>
        </div>

        {/* Header with + button */}
        <div className="channel-settings-header">
          <span className="channel-settings-header-label">
            {activeTab === "channels" ? t("channelsTitle") : t("categoriesTitle")}
          </span>
          <button
            onClick={() => setShowCreateModal(true)}
            className="settings-btn channel-settings-header-btn"
          >
            +
          </button>
        </div>

        {/* ═══ Channels Tab — left panel ═══ */}
        {activeTab === "channels" && (
          <div className="channel-settings-ch-list">
            {allChannels.map((ch) => (
              <div
                key={ch.id}
                className={`role-list-item channel-settings-ch-row${ch.id === selectedChannel?.id ? " active" : ""}`}
                onClick={() => setSelectedChannel(ch)}
              >
                <span className="channel-settings-ch-icon">
                  {ch.type === "voice" ? "\uD83D\uDD0A" : "#"}
                </span>
                <span className="role-list-name" title={ch.name}>{ch.name}</span>
                <button
                  className="channel-settings-delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteChannel(ch.id, ch.name);
                  }}
                  title={t("deleteChannel")}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}

        {/* ═══ Categories Tab — left panel ═══ */}
        {activeTab === "categories" && (
          <div className="channel-settings-ch-list">
            {realCategories.length === 0 ? (
              <div className="no-channel" style={{ padding: "16px 8px" }}>
                {t("noCategoriesYet")}
              </div>
            ) : (
              realCategories.map((cat) => (
                <div
                  key={cat.id}
                  className={`role-list-item channel-settings-ch-row${cat.id === selectedCategory?.id ? " active" : ""}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  <span className="channel-settings-ch-icon">&#x25BC;</span>
                  <span className="role-list-name" title={cat.name}>{cat.name}</span>
                  <button
                    className="channel-settings-delete"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteCategory(cat.id, cat.name);
                    }}
                    title={t("deleteCategory")}
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Right Panel */}
      <div className="channel-settings-right">
        {hasSelection && (
          <SettingsDetailBack
            onBack={clearSelection}
            label={activeTab === "channels" ? selectedChannel?.name : selectedCategory?.name}
          />
        )}

        {/* ═══ Channels Tab — right panel ═══ */}
        {activeTab === "channels" && (
          selectedChannel ? (
            <div className="channel-perm-section">
              <h2 className="settings-section-title channel-settings-right-title">
                {selectedChannel.type === "voice" ? "\uD83D\uDD0A" : "#"} {selectedChannel.name}
              </h2>

              {/* Channel name edit */}
              <div className="channel-settings-rename-row">
                <label className="settings-label">{t("channelName")}</label>
                <div className="channel-settings-rename-input-row">
                  <div className="name-input-with-emoji">
                    <input
                      className="settings-input"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && channelNameChanged) handleRenameChannel();
                        if (e.key === "Escape") setEditName(selectedChannel.name);
                      }}
                      maxLength={50}
                    />
                    <button
                      ref={chEmojiButtonRef}
                      type="button"
                      className="name-emoji-btn"
                      onClick={() => setShowChEmojiPicker((p) => !p)}
                      title={t("emoji", { ns: "chat" })}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                        <line x1="9" y1="9" x2="9.01" y2="9" />
                        <line x1="15" y1="9" x2="15.01" y2="9" />
                      </svg>
                    </button>
                    {showChEmojiPicker && (
                      <div className="name-emoji-picker-wrap">
                        <EmojiPicker
                          toggle={chEmojiButtonRef}
                          onSelect={(emoji) => {
                            setEditName((prev) => {
                              const next = (prev ?? editName) + emoji;
                              return [...next].length <= 50 ? next : prev;
                            });
                            setShowChEmojiPicker(false);
                          }}
                          onClose={() => setShowChEmojiPicker(false)}
                        />
                      </div>
                    )}
                  </div>
                  {channelNameChanged && (
                    <button
                      className="settings-btn"
                      onClick={handleRenameChannel}
                      disabled={isSavingName}
                    >
                      {isSavingName ? "..." : tSettings("save")}
                    </button>
                  )}
                </div>
              </div>

              {/* Channel category select */}
              <div className="channel-settings-cat-row">
                <label className="settings-label">{t("moveToCategory")}</label>
                <select
                  className="channel-settings-cat-select"
                  value={editCategoryId}
                  onChange={(e) => handleChangeCategory(e.target.value)}
                  disabled={isSavingCategory}
                >
                  <option value="">{t("channelNoCategory")}</option>
                  {realCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Channel permissions */}
              <ChannelPermissionEditor channel={selectedChannel} />
            </div>
          ) : (
            <div className="no-channel">
              {tSettings("selectChannelToEdit")}
            </div>
          )
        )}

        {/* ═══ Categories Tab — right panel ═══ */}
        {activeTab === "categories" && (
          selectedCategory ? (
            <div className="channel-perm-section">
              <h2 className="settings-section-title channel-settings-right-title">
                {selectedCategory.name}
              </h2>

              {/* Category name edit */}
              <div className="channel-settings-rename-row">
                <label className="settings-label">{t("categoryName")}</label>
                <div className="channel-settings-rename-input-row">
                  <div className="name-input-with-emoji">
                    <input
                      className="settings-input"
                      value={editCatName}
                      onChange={(e) => setEditCatName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && catNameChanged) handleRenameCategory();
                        if (e.key === "Escape") setEditCatName(selectedCategory.name);
                      }}
                      maxLength={50}
                    />
                    <button
                      ref={catEmojiButtonRef}
                      type="button"
                      className="name-emoji-btn"
                      onClick={() => setShowCatEmojiPicker((p) => !p)}
                      title={t("emoji", { ns: "chat" })}
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                        <line x1="9" y1="9" x2="9.01" y2="9" />
                        <line x1="15" y1="9" x2="15.01" y2="9" />
                      </svg>
                    </button>
                    {showCatEmojiPicker && (
                      <div className="name-emoji-picker-wrap">
                        <EmojiPicker
                          toggle={catEmojiButtonRef}
                          onSelect={(emoji) => {
                            setEditCatName((prev) => {
                              const next = (prev ?? editCatName) + emoji;
                              return [...next].length <= 50 ? next : prev;
                            });
                            setShowCatEmojiPicker(false);
                          }}
                          onClose={() => setShowCatEmojiPicker(false)}
                        />
                      </div>
                    )}
                  </div>
                  {catNameChanged && (
                    <button
                      className="settings-btn"
                      onClick={handleRenameCategory}
                      disabled={isSavingCatName}
                    >
                      {isSavingCatName ? "..." : tSettings("save")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="no-channel">
              {t("selectCategoryToEdit")}
            </div>
          )
        )}
      </div>

      {/* Create Channel/Category Modal */}
      {showCreateModal && (
        <CreateChannelModal onClose={() => setShowCreateModal(false)} />
      )}
    </div>
  );
}

export default ChannelSettings;
