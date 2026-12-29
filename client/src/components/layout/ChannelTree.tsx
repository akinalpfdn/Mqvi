/**
 * ChannelTree — Collapsible tree with Friends, DMs, and Server sections.
 * Friends and DM sections are extracted into their own components.
 */

import { useState, useRef, useCallback, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useSidebarStore } from "../../stores/sidebarStore";
import { useChannelStore } from "../../stores/channelStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { useServerStore } from "../../stores/serverStore";
import { useUIStore, type TabServerInfo } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useActiveMembers } from "../../stores/memberStore";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { hasPermission, Permissions, resolveChannelPermissions } from "../../utils/permissions";
import { useChannelPermissionStore } from "../../stores/channelPermissionStore";
import { useMobileStore } from "../../stores/mobileStore";
import { useSpotlightStore } from "../../stores/spotlightStore";
import { channelTourTarget } from "../../utils/guideTours";
import "./PhoneChannels.css";
import PhoneActionSheet from "../shared/PhoneActionSheet";
import ContextMenu from "../shared/ContextMenu";
import VoiceUserContextMenu from "../voice/VoiceUserContextMenu";
import MuteDurationPicker from "../servers/MuteDurationPicker";
import MemberCard from "../members/MemberCard";
import InviteFriendsModal from "../servers/InviteFriendsModal";
import AddServerModal from "../servers/AddServerModal";
import CreateChannelModal from "../channels/CreateChannelModal";
import ChannelMuteDurationPicker from "../channels/ChannelMuteDurationPicker";
import ChannelPermissionEditor from "../settings/ChannelPermissionEditor";
import Modal from "../shared/Modal";
import EmojiPicker from "../shared/EmojiPicker";
import type { SidebarRoot } from "./sidebarNavigation";
import FriendsSection from "./FriendsSection";
import DMSection from "./DMSection";
import ServerList from "./ServerList";
import { openMobileServer } from "../../stores/shared/mobileServer";
import CategoryItem from "./CategoryItem";
import ChannelItem from "./ChannelItem";
import { prepareTabFlight } from "./useTabFlight";
import VoiceParticipantList from "./VoiceParticipantList";
import { useContextMenu, type ContextMenuItem } from "../../hooks/useContextMenu";
import { searchKey } from "../../utils/mobileSearch";
import { useConfirm } from "../../hooks/useConfirm";
import type { Channel, User } from "../../types";

type ChannelTreeProps = {
  onJoinVoice: (channelId: string) => void | Promise<void>;
  onVoiceEntry?: (channelId: string, button: HTMLElement) => (open: boolean) => void;
  desktop?: {
    active: SidebarRoot;
    renderPages: (pages: Record<SidebarRoot, ReactNode>) => ReactNode;
  };
  serversOnly?: boolean;
  preview?: boolean;
};

function ChannelTree({ onJoinVoice, onVoiceEntry, desktop, serversOnly = false, preview = false }: ChannelTreeProps) {
  const toggleSection = useSidebarStore((s) => s.toggleSection);
  const expandedSections = useSidebarStore((s) => s.expandedSections);

  function isSectionExpanded(key: string): boolean {
    return expandedSections[key] ?? true;
  }

  const closeAllDrawers = useMobileStore((s) => s.closeAllDrawers);

  const categories = useChannelStore((s) => s.categories);
  const selectedChannelId = useChannelStore((s) => s.selectedChannelId);
  const selectChannel = useChannelStore((s) => s.selectChannel);
  const servers = useServerStore((s) => s.servers);
  const activeServerId = useServerStore((s) => s.activeServerId);
  const mutedServerIds = useServerStore((s) => s.mutedServerIds);

  const confirmDialog = useConfirm();

  const { menuState: catMenuState, openMenu: openCatMenu, closeMenu: closeCatMenu } = useContextMenu();

  const [menuTarget, setMenuTarget] = useState<{ id: string; title: string; manage: boolean } | null>(null);

  // Channel context menu
  const { menuState: chMenuState, openMenu: openChMenu, closeMenu: closeChMenu } = useContextMenu();
  // User profile card state (shared between sections)
  const [userCardTarget, setUserCardTarget] = useState<{
    user: User;
    top: number;
    left: number;
  } | null>(null);

  // Mute duration picker state
  const [mutePicker, setMutePicker] = useState<{
    serverId: string;
    x: number;
    y: number;
  } | null>(null);

  // Invite Friends modal state
  const [inviteTarget, setInviteTarget] = useState<{
    serverId: string;
    serverName: string;
  } | null>(null);

  // Channel mute duration picker state
  const [channelMutePicker, setChannelMutePicker] = useState<{
    channelId: string;
    x: number;
    y: number;
  } | null>(null);

  // Inline rename state
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null);
  const [renamingChannelId, setRenamingChannelId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showRenameEmoji, setShowRenameEmoji] = useState(false);
  const renameEmojiBtnRef = useRef<HTMLButtonElement>(null);
  const [emojiPickerPos, setEmojiPickerPos] = useState<{ top: number; left: number } | null>(null);

  // Recalculate portal picker position when opened
  const openRenameEmojiPicker = useCallback(() => {
    setShowRenameEmoji((prev) => {
      const next = !prev;
      if (next && renameEmojiBtnRef.current) {
        const rect = renameEmojiBtnRef.current.getBoundingClientRect();
        setEmojiPickerPos({ top: rect.top, left: rect.right + 6 });
      }
      return next;
    });
  }, []);

  // Close portal picker on scroll (sidebar scroll changes position)
  useEffect(() => {
    if (!showRenameEmoji) return;
    function handleScroll() { setShowRenameEmoji(false); }
    const tree = document.querySelector(".ch-tree:not([inert])");
    tree?.addEventListener("scroll", handleScroll);
    return () => tree?.removeEventListener("scroll", handleScroll);
  }, [showRenameEmoji]);

  // Channel permission modal state
  const [permModalChannel, setPermModalChannel] = useState<Channel | null>(null);

  // Add Server modal state
  const [showAddServer, setShowAddServer] = useState(false);

  const openTab = useUIStore((s) => s.openTab);
  const voiceStates = useVoiceStore((s) => s.voiceStates);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const unreadCounts = useReadStateStore((s) => s.unreadCounts);

  const currentUser = useAuthStore((s) => s.user);
  const members = useActiveMembers();
  const addToast = useToastStore((s) => s.addToast);
  const mutedChannelIds = useChannelStore((s) => s.mutedChannelIds);
  const unmuteChannel = useChannelStore((s) => s.unmuteChannel);
  const updateChannel = useChannelStore((s) => s.updateChannel);
  const deleteChannel = useChannelStore((s) => s.deleteChannel);
  const updateCategory = useChannelStore((s) => s.updateCategory);
  const deleteCategory = useChannelStore((s) => s.deleteCategory);
  const { t: tCh } = useTranslation("channels");

  // MANAGE_CHANNELS permission
  const currentMember = members.find((m) => m.id === currentUser?.id);
  // Fetch once per eligible server, independent of desktop tab switches.
  // Subsequent count changes arrive via join_request_update.
  const pageId = useMobileStore((s) => serversOnly ? s.serverPageId : null);
  const canApproveMembers = !!currentMember && hasPermission(currentMember.effective_permissions, Permissions.ApproveMembers);
  const fetchJoinRequestCount = useJoinRequestStore((s) => s.fetchCount);
  useEffect(() => {
    if (!preview && (!serversOnly || pageId === activeServerId) && activeServerId && canApproveMembers) {
      fetchJoinRequestCount(activeServerId);
    }
  }, [preview, serversOnly, pageId, activeServerId, canApproveMembers, fetchJoinRequestCount]);

  const canManageChannels = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.ManageChannels)
    : false;

  // MOVE_MEMBERS permission (voice user drag & drop)
  const canMoveMembers = currentMember
    ? hasPermission(currentMember.effective_permissions, Permissions.MoveMembers)
    : false;

  // Channel permission overrides for ConnectVoice check
  const overridesByChannel = useChannelPermissionStore((s) => s.overridesByChannel);
  const fetchOverridesForChannels = useChannelPermissionStore((s) => s.fetchOverridesForChannels);

  // Fetch overrides for all voice channels when categories change
  useEffect(() => {
    if (preview) return;
    const voiceChannelIds: string[] = [];
    for (const cg of categories) {
      for (const ch of cg.channels) {
        if (ch.type === "voice") voiceChannelIds.push(ch.id);
      }
    }
    if (voiceChannelIds.length > 0) {
      fetchOverridesForChannels(voiceChannelIds);
    }
  }, [preview, categories, fetchOverridesForChannels]);

  /** Check if current user can connect to a voice channel (considering overrides) */
  const canConnectVoice = useCallback(
    (channelId: string): boolean => {
      if (!currentMember) return false;
      const basePerms = currentMember.effective_permissions;
      const roleIds = currentMember.roles.map((r) => r.id);
      const overrides = overridesByChannel[channelId] ?? [];
      const effective = resolveChannelPermissions(basePerms, roleIds, overrides);
      return (effective & Permissions.ConnectVoice) !== 0;
    },
    [currentMember, overridesByChannel]
  );

  // A guide tour points only at channels the user can use. Send permission needs a text
  // channel's overrides, which the tree does not otherwise load: fetch them (once each, cached)
  // only while the "say hi in a channel" tour is running.
  const messageTourRunning = useSpotlightStore((s) => s.tour?.step === "message");
  const fetchedChannels = useChannelPermissionStore((s) => s.fetchedChannels);
  useEffect(() => {
    if (preview || !messageTourRunning) return;
    const textIds = categories.flatMap((cg) => cg.channels.filter((ch) => ch.type === "text").map((ch) => ch.id));
    if (textIds.length > 0) fetchOverridesForChannels(textIds);
  }, [preview, messageTourRunning, categories, fetchOverridesForChannels]);

  const canSendText = useCallback(
    (channelId: string): boolean => {
      if (!currentMember || !fetchedChannels.has(channelId)) return false;
      const roleIds = currentMember.roles.map((r) => r.id);
      const effective = resolveChannelPermissions(currentMember.effective_permissions, roleIds, overridesByChannel[channelId] ?? []);
      return (effective & (Permissions.Admin | Permissions.SendMessages)) !== 0;
    },
    [currentMember, overridesByChannel, fetchedChannels]
  );

  // WS send for voice user drag & drop
  const wsSend = useVoiceStore((s) => s._wsSend);

  // ─── Voice User Context Menu State ───
  const [voiceCtxMenu, setVoiceCtxMenu] = useState<{
    userId: string;
    username: string;
    displayName: string;
    avatarUrl: string;
    x: number;
    y: number;
  } | null>(null);

  // ─── Create Channel/Category Modal State ───
  const [createServerId, setCreateServerId] = useState<string | null>(null);
  if (createServerId && createServerId !== activeServerId) setCreateServerId(null);
  const [createModalMode, setCreateModalMode] = useState<"category" | "channel" | undefined>(undefined);
  const [createModalCategoryId, setCreateModalCategoryId] = useState<string | undefined>(undefined);

  // ─── Channel Drag & Drop State ───

  const reorderChannels = useChannelStore((s) => s.reorderChannels);

  /** Dragged channel ID */
  const dragChannelIdRef = useRef<string | null>(null);
  /** Source category ID of dragged channel */
  const dragCategoryIdRef = useRef<string | null>(null);
  /** Drop indicator position */
  const [dropIndicator, setDropIndicator] = useState<{
    channelId: string;
    position: "above" | "below";
  } | null>(null);

  // ─── Voice User Drag & Drop State ───

  /** Dragged voice user ID */
  const dragVoiceUserIdRef = useRef<string | null>(null);
  /** Source channel ID of dragged voice user */
  const dragVoiceSourceChannelRef = useRef<string | null>(null);
  /** Dragging user ID (state for CSS class — ref doesn't trigger render) */
  const [draggingVoiceUserId, setDraggingVoiceUserId] = useState<string | null>(null);
  /** Hovered voice channel drop target ID */
  const [voiceDropTargetId, setVoiceDropTargetId] = useState<string | null>(null);

  // ─── Category Drag & Drop State ───

  const reorderCategories = useChannelStore((s) => s.reorderCategories);

  /** Dragged category ID */
  const dragCatReorderIdRef = useRef<string | null>(null);
  /** Category drop indicator position */
  const [catDropIndicator, setCatDropIndicator] = useState<{
    categoryId: string;
    position: "above" | "below";
  } | null>(null);

  function handleCatDragStart(e: React.DragEvent, categoryId: string) {
    e.stopPropagation();
    dragCatReorderIdRef.current = categoryId;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/category", categoryId);
  }

  function handleCatDragOver(e: React.DragEvent, categoryId: string) {
    // Only handle if a category is being dragged (not a channel)
    if (!dragCatReorderIdRef.current) return;
    if (dragCatReorderIdRef.current === categoryId) {
      e.preventDefault();
      setCatDropIndicator(null);
      return;
    }

    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const pos: "above" | "below" = e.clientY < midY ? "above" : "below";
    setCatDropIndicator({ categoryId, position: pos });
  }

  function handleCatDragLeave() {
    setCatDropIndicator(null);
  }

  function handleCatDrop(e: React.DragEvent, targetCategoryId: string) {
    e.preventDefault();
    setCatDropIndicator(null);

    const dragId = dragCatReorderIdRef.current;
    dragCatReorderIdRef.current = null;

    if (!dragId || dragId === targetCategoryId) return;

    // Filter out uncategorized — only named categories are reorderable
    const namedCategories = categories.filter((cg) => cg.category.id !== "");
    const dragIdx = namedCategories.findIndex((cg) => cg.category.id === dragId);
    const targetIdx = namedCategories.findIndex((cg) => cg.category.id === targetCategoryId);
    if (dragIdx === -1 || targetIdx === -1) return;

    const ordered = [...namedCategories];
    const [dragged] = ordered.splice(dragIdx, 1);

    let insertIdx = ordered.findIndex((cg) => cg.category.id === targetCategoryId);
    if (insertIdx === -1) insertIdx = ordered.length;

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    if (e.clientY >= midY) insertIdx += 1;

    ordered.splice(insertIdx, 0, dragged);

    const items = ordered.map((cg, idx) => ({ id: cg.category.id, position: idx }));
    reorderCategories(items).then((ok) => {
      if (!ok) addToast("error", tCh("reorderError"));
    });
  }

  function handleCatDragEnd() {
    dragCatReorderIdRef.current = null;
    setCatDropIndicator(null);
  }

  function handleCatRowDragOver(e: React.DragEvent, categoryId: string) {
    if (dragCatReorderIdRef.current) {
      handleCatDragOver(e, categoryId);
    } else {
      handleCategoryHeaderDragOver(e);
    }
  }

  function handleCatRowDrop(e: React.DragEvent, categoryId: string) {
    if (dragCatReorderIdRef.current) {
      handleCatDrop(e, categoryId);
    } else {
      handleCategoryHeaderDrop(e, categoryId);
    }
  }

  function handleDragStart(channelId: string, categoryId: string) {
    dragChannelIdRef.current = channelId;
    dragCategoryIdRef.current = categoryId;
  }

  function handleDragOver(e: React.DragEvent, channelId: string) {
    // Ignore self-drag
    if (dragChannelIdRef.current === channelId) {
      e.preventDefault();
      setDropIndicator(null);
      return;
    }

    e.preventDefault();

    // Determine above/below based on mouse position
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const pos: "above" | "below" = e.clientY < midY ? "above" : "below";

    setDropIndicator({ channelId, position: pos });
  }

  function handleDragLeave() {
    setDropIndicator(null);
  }

  /** Channel dragged onto a category header — move channel to that category. */
  function handleCategoryHeaderDragOver(e: React.DragEvent) {
    if (!dragChannelIdRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }

  /** Drop channel onto category header — append to end of that category. */
  function handleCategoryHeaderDrop(e: React.DragEvent, targetCategoryId: string) {
    e.preventDefault();
    setDropIndicator(null);

    const dragId = dragChannelIdRef.current;
    const dragCatId = dragCategoryIdRef.current;
    dragChannelIdRef.current = null;
    dragCategoryIdRef.current = null;

    if (!dragId) return;
    // Same category — no-op
    if (dragCatId === targetCategoryId) return;

    // Find source category and channel
    const sourceCat = categories.find((c) => c.category.id === dragCatId);
    if (!sourceCat) return;

    const draggedChannel = sourceCat.channels.find((ch) => ch.id === dragId);
    if (!draggedChannel) return;

    // Target category (may not exist for uncategorized id="")
    const targetCat = categories.find((c) => c.category.id === targetCategoryId);

    // Build reorder items: source minus dragged + dragged appended to target
    const items: { id: string; position: number; category_id?: string }[] = [];

    const sourceRemaining = sourceCat.channels.filter((ch) => ch.id !== dragId);
    sourceRemaining.forEach((ch, idx) => {
      items.push({ id: ch.id, position: idx });
    });

    const targetChannels = targetCat?.channels ?? [];
    targetChannels.forEach((ch, idx) => {
      items.push({ id: ch.id, position: idx });
    });
    items.push({
      id: dragId,
      position: targetChannels.length,
      category_id: targetCategoryId,
    });

    reorderChannels(items).then((ok) => {
      if (!ok) addToast("error", tCh("reorderError"));
    });
  }

  function handleDrop(e: React.DragEvent, targetChannelId: string, categoryId: string) {
    e.preventDefault();
    setDropIndicator(null);

    const dragId = dragChannelIdRef.current;
    const dragCatId = dragCategoryIdRef.current;
    dragChannelIdRef.current = null;
    dragCategoryIdRef.current = null;

    if (!dragId || dragId === targetChannelId) return;

    const isCrossCategory = dragCatId !== categoryId;

    if (isCrossCategory) {
      // Cross-category drag-and-drop
      const sourceCat = categories.find((c) => c.category.id === dragCatId);
      const targetCat = categories.find((c) => c.category.id === categoryId);
      if (!sourceCat || !targetCat) return;

      const draggedChannel = sourceCat.channels.find((ch) => ch.id === dragId);
      if (!draggedChannel) return;

      // Calculate insertion point in target category
      const targetOrdered = [...targetCat.channels];
      let insertIdx = targetOrdered.findIndex((ch) => ch.id === targetChannelId);
      if (insertIdx === -1) insertIdx = targetOrdered.length;

      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (e.clientY >= midY) insertIdx += 1;

      // Insert dragged channel at target position
      targetOrdered.splice(insertIdx, 0, draggedChannel);

      // Build reorder items for both source and target categories
      const items: { id: string; position: number; category_id?: string }[] = [];

      const sourceRemaining = sourceCat.channels.filter((ch) => ch.id !== dragId);
      sourceRemaining.forEach((ch, idx) => {
        items.push({ id: ch.id, position: idx });
      });

      targetOrdered.forEach((ch, idx) => {
        if (ch.id === dragId) {
          // Moved channel — update category_id
          items.push({ id: ch.id, position: idx, category_id: categoryId });
        } else {
          items.push({ id: ch.id, position: idx });
        }
      });

      reorderChannels(items).then((ok) => {
        if (!ok) addToast("error", tCh("reorderError"));
      });
    } else {
      // Same-category reorder
      const cat = categories.find((c) => c.category.id === categoryId);
      if (!cat) return;

      const ordered = [...cat.channels];
      const dragIdx = ordered.findIndex((ch) => ch.id === dragId);
      const targetIdx = ordered.findIndex((ch) => ch.id === targetChannelId);
      if (dragIdx === -1 || targetIdx === -1) return;

      const [dragged] = ordered.splice(dragIdx, 1);

      let insertIdx = ordered.findIndex((ch) => ch.id === targetChannelId);
      if (insertIdx === -1) insertIdx = ordered.length;

      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (e.clientY >= midY) insertIdx += 1;

      ordered.splice(insertIdx, 0, dragged);

      const items = ordered.map((ch, idx) => ({ id: ch.id, position: idx }));
      reorderChannels(items).then((ok) => {
        if (!ok) addToast("error", tCh("reorderError"));
      });
    }
  }

  function handleDragEnd() {
    dragChannelIdRef.current = null;
    dragCategoryIdRef.current = null;
    setDropIndicator(null);
  }

  // ─── Voice User Drag Handlers ───

  // stopPropagation prevents conflict with channel reorder drag
  function handleVoiceUserDragStart(e: React.DragEvent, userId: string, channelId: string) {
    e.stopPropagation();
    dragVoiceUserIdRef.current = userId;
    dragVoiceSourceChannelRef.current = channelId;
    setDraggingVoiceUserId(userId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/voice-user", userId);
  }

  /** Clear all voice drag state on drop or cancel. */
  function handleVoiceUserDragEnd() {
    dragVoiceUserIdRef.current = null;
    dragVoiceSourceChannelRef.current = null;
    setDraggingVoiceUserId(null);
    setVoiceDropTargetId(null);
  }

  /** Unified DragOver — handles both channel reorder and voice user move on the same element. */
  function handleChannelDragOver(
    e: React.DragEvent,
    channelId: string,
    channelType: string
  ) {
    if (dragVoiceUserIdRef.current) {
      // Block drop on non-voice, same channel, or channel where mover lacks ConnectVoice
      if (channelType !== "voice" || dragVoiceSourceChannelRef.current === channelId || !canConnectVoice(channelId)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setVoiceDropTargetId(channelId);
      return;
    }
    handleDragOver(e, channelId);
  }

  // Filter out false leave events when cursor moves between child elements
  function handleChannelDragLeave(e: React.DragEvent) {
    if (dragVoiceUserIdRef.current) {
      const related = e.relatedTarget as Node | null;
      if (related && e.currentTarget.contains(related)) return;
      setVoiceDropTargetId(null);
      return;
    }
    handleDragLeave();
  }

  /** Unified Drop — voice user move (via WS) or channel reorder. */
  function handleChannelDrop(e: React.DragEvent, targetChannelId: string, categoryId: string) {
    if (dragVoiceUserIdRef.current) {
      e.preventDefault();
      const targetUserId = dragVoiceUserIdRef.current;
      dragVoiceUserIdRef.current = null;
      dragVoiceSourceChannelRef.current = null;
      setDraggingVoiceUserId(null);
      setVoiceDropTargetId(null);
      wsSend?.("voice_move_user", {
        target_user_id: targetUserId,
        target_channel_id: targetChannelId,
      });
      return;
    }
    handleDrop(e, targetChannelId, categoryId);
  }

  // ─── Handlers ───

  /** Active server info for tab display */
  function getActiveServerInfo(): TabServerInfo | undefined {
    if (!activeServerId) return undefined;
    const srv = servers.find((s) => s.id === activeServerId);
    if (!srv) return undefined;
    return { serverId: srv.id, serverName: srv.name, serverIconUrl: srv.icon_url };
  }

  function handleTextChannelClick(channelId: string, channelName: string, row: HTMLElement) {
    if (desktop) prepareTabFlight(row, channelId);
    selectChannel(channelId);
    openTab(channelId, "text", channelName, getActiveServerInfo());
    closeAllDrawers();
  }

  const [joining, setJoining] = useState<string | null>(null);

  async function handleVoiceChannelClick(channelId: string, channelName: string, button: HTMLElement) {
    if (serversOnly) {
      if (joining || preview || !activeServerId) return;
      const finishEntry = onVoiceEntry?.(channelId, button);
      let open = currentVoiceChannelId === channelId;
      if (!open) {
        setJoining(channelId);
        try {
          await onJoinVoice(channelId);
          // A delayed permission prompt must not reopen a page the user has left.
          open = button.isConnected && !button.closest("[inert]") &&
            useVoiceStore.getState().currentVoiceChannelId === channelId &&
            useMobileStore.getState().serverPageId === activeServerId &&
            useServerStore.getState().activeServerId === activeServerId;
        } finally {
          setJoining(null);
          finishEntry?.(open);
        }
        if (!open) return;
      } else {
        finishEntry?.(true);
      }
    } else {
      onJoinVoice(channelId);
    }
    openTab(channelId, "voice", channelName, getActiveServerInfo());
    closeAllDrawers();
  }

  // Callback for FriendsSection / DMSection to show user profile card
  const handleShowUserCard = useCallback((user: User, top: number, left: number) => {
    setUserCardTarget({ user, top, left });
  }, []);

  // ─── Category Context Menu ───

  function handleCategoryContextMenu(e: React.MouseEvent, categoryId: string, categoryName: string) {
    if (!canManageChannels) return;

    const items: ContextMenuItem[] = [
      {
        label: tCh("renameCategory"),
        onClick: () => {
          setShowRenameEmoji(false);
          setRenamingChannelId(null);
          setRenamingCategoryId(categoryId);
          setRenameValue(categoryName);
        },
      },
      {
        label: tCh("deleteCategory"),
        danger: true,
        separator: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: tCh("deleteCategory"),
            message: tCh("deleteCategoryConfirm", { name: categoryName }),
            confirmLabel: tCh("deleteCategory"),
            danger: true,
          });
          if (!ok || activeServerId !== useServerStore.getState().activeServerId) return;
          if (await deleteCategory(categoryId)) {
            addToast("success", tCh("categoryDeleted"));
          } else {
            addToast("error", tCh("categoryDeleteError"));
          }
        },
      },
    ];

    if (serversOnly) setMenuTarget({ id: categoryId, title: categoryName, manage: canManageChannels });
    openCatMenu(e, items);
  }

  // ─── Channel Context Menu ───

  function handleChannelContextMenu(e: React.MouseEvent, ch: Channel) {
    const items: ContextMenuItem[] = [];

    if (canManageChannels) {
      items.push({
        label: tCh("renameChannel"),
        onClick: () => {
          setShowRenameEmoji(false);
          setRenamingCategoryId(null);
          setRenamingChannelId(ch.id);
          setRenameValue(ch.name);
        },
      });
      items.push({
        label: tCh("channelPermissions"),
        onClick: () => setPermModalChannel(ch),
      });
      items.push({
        label: tCh("deleteChannel"),
        danger: true,
        separator: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: tCh("deleteChannel"),
            message: tCh("deleteConfirm", { name: ch.name }),
            confirmLabel: tCh("deleteChannel"),
            danger: true,
          });
          if (!ok || activeServerId !== useServerStore.getState().activeServerId) return;
          if (await deleteChannel(ch.id)) {
            addToast("success", tCh("channelDeleted"));
          } else {
            addToast("error", tCh("channelDeleteError"));
          }
        },
      });
    }

    // Mute/unmute — text channels only
    if (ch.type === "text") {
      const isMuted = mutedChannelIds.has(ch.id);
      items.push({
        label: isMuted ? tCh("unmuteChannel") : tCh("muteChannel"),
        separator: items.length > 0,
        onClick: async () => {
          if (isMuted) {
            const ok = await unmuteChannel(ch.id);
            if (ok) addToast("success", tCh("channelUnmuted"));
          } else {
            setChannelMutePicker({ channelId: ch.id, x: e.clientX, y: e.clientY });
          }
        },
      });
    }

    if (items.length === 0) return;
    if (serversOnly) setMenuTarget({ id: ch.id, title: ch.name, manage: canManageChannels });
    openChMenu(e, items);
  }

  // ─── Inline Rename Handlers ───

  async function handleCategoryRenameSubmit() {
    const id = renamingCategoryId;
    const name = renameValue.trim();
    setRenamingCategoryId(null);

    if (!id || !name || !activeServerId || !canManageChannels) return;

    if (await updateCategory(id, { name })) {
      addToast("success", tCh("categoryUpdated"));
    } else {
      addToast("error", tCh("categoryUpdateError"));
    }
  }

  async function handleChannelRenameSubmit() {
    const id = renamingChannelId;
    const name = renameValue.trim();
    setRenamingChannelId(null);

    if (!id || !name || !activeServerId || !canManageChannels) return;

    if (await updateChannel(id, { name })) {
      addToast("success", tCh("channelUpdated"));
    } else {
      addToast("error", tCh("channelUpdateError"));
    }
  }

  const readLockedIds = new Set<string>();
  const roleIds = currentMember?.roles.map((role) => role.id) ?? [];
  const visibleCategories = serversOnly && currentMember ? categories.map((group) => ({
    ...group,
    channels: group.channels.filter((ch) => {
      if (!fetchedChannels.has(ch.id)) return true;
      const perms = resolveChannelPermissions(currentMember.effective_permissions, roleIds, overridesByChannel[ch.id] ?? []);
      if (ch.type === "text" && !hasPermission(perms, Permissions.ReadMessages)) readLockedIds.add(ch.id);
      return hasPermission(perms, Permissions.ViewChannel) || ch.id === currentVoiceChannelId;
    }),
  })) : categories;
  const hasChannel = (id: string) => visibleCategories.some((group) => group.channels.some((ch) => ch.id === id));
  function cancelRename() {
    setRenamingChannelId(null);
    setRenamingCategoryId(null);
  }
  if (serversOnly && ((renamingChannelId && (!canManageChannels || !hasChannel(renamingChannelId))) ||
      (renamingCategoryId && (!canManageChannels || !categories.some((group) => group.category.id === renamingCategoryId))))) {
    cancelRename();
  }
  if (serversOnly && menuTarget && (menuTarget.manage !== canManageChannels ||
      (chMenuState.isOpen && !hasChannel(menuTarget.id)) ||
      (catMenuState.isOpen && !categories.some((group) => group.category.id === menuTarget.id)))) {
    setMenuTarget(null);
    closeCatMenu();
    closeChMenu();
  }

  const friends = (
    <FriendsSection tabbed={!!desktop} preview={!!desktop && desktop.active !== "friends"} onShowUserCard={handleShowUserCard} />
  );
  const chats = <DMSection tabbed={!!desktop} onShowUserCard={handleShowUserCard} />;
  const serverList = (
      <ServerList
        tabbed={!!desktop}
        phone={serversOnly}
        onAddServer={() => setShowAddServer(true)}
        onCreateChannel={() => {
          setCreateModalMode(undefined);
          setCreateModalCategoryId(undefined);
          setCreateServerId(activeServerId);
        }}
        onInviteServer={(serverId, serverName) => setInviteTarget({ serverId, serverName })}
        onMuteServer={(serverId, x, y) => setMutePicker({ serverId, x, y })}
        renderServerBody={(srvId, filter = "") => {
          const query = searchKey(filter);
          const groups = query ? visibleCategories.flatMap((group) => {
            if (searchKey(group.category.name).includes(query)) return [group];
            const channels = group.channels.filter((ch) => searchKey(ch.name).includes(query));
            return channels.length ? [{ ...group, channels }] : [];
          }) : visibleCategories;
          if (query && !groups.length) return <div role="status" className="phone-server-empty">{tCh("common:noResults")}</div>;
          return <>
            {!serversOnly && canManageChannels &&
              categories.length > 0 && !categories.some((c) => c.category.id === "") && (
              <div
                className="ch-tree-uncat-drop"
                onDragOver={handleCategoryHeaderDragOver}
                onDrop={(e) => handleCategoryHeaderDrop(e, "")}
              />
            )}

            {groups.map((cg) => {
                    const isUncategorized = cg.category.id === "";
                    const catKey = isUncategorized ? "cat:__uncategorized__" : `cat:${cg.category.id}`;
                    const catExpanded = isUncategorized || !!query || isSectionExpanded(catKey);
                    const unreadInGroup = serversOnly && !catExpanded && !mutedServerIds.has(srvId)
                      ? cg.channels.reduce((sum, ch) => sum + (mutedChannelIds.has(ch.id) || readLockedIds.has(ch.id) ? 0 : unreadCounts[ch.id] ?? 0), 0)
                      : 0;
                    const channels = serversOnly && isUncategorized
                      ? [...cg.channels.filter((ch) => ch.type === "text"), ...cg.channels.filter((ch) => ch.type === "voice")]
                      : cg.channels;
                    const catId = cg.category.id;
                    const catDropClass =
                      catDropIndicator?.categoryId === catId && catDropIndicator.position === "above" ? " cat-drop-above"
                      : catDropIndicator?.categoryId === catId && catDropIndicator.position === "below" ? " cat-drop-below"
                      : "";

                    return (
                      <CategoryItem
                        key={catId || "__uncategorized__"}
                        phone={serversOnly}
                        unread={unreadInGroup}
                        searching={!!query}
                        category={cg.category}
                        isUncategorized={isUncategorized}
                        expanded={catExpanded}
                        canManageChannels={canManageChannels}
                        onToggle={() => toggleSection(catKey)}
                        onContextMenu={(e) => handleCategoryContextMenu(e, catId, cg.category.name)}
                        onCreateChannel={() => {
                          setCreateModalMode("channel");
                          setCreateModalCategoryId(catId);
                          setCreateServerId(activeServerId);
                        }}
                        catDropClass={catDropClass}
                        onCatDragStart={(e) => handleCatDragStart(e, catId)}
                        onCatRowDragOver={(e) => handleCatRowDragOver(e, catId)}
                        onCatDragLeave={handleCatDragLeave}
                        onCatRowDrop={(e) => handleCatRowDrop(e, catId)}
                        onCatDragEnd={handleCatDragEnd}
                        onUncatDragOver={handleCategoryHeaderDragOver}
                        onUncatDrop={(e) => handleCategoryHeaderDrop(e, "")}
                        isRenaming={!serversOnly && renamingCategoryId === catId}
                        renameValue={renameValue}
                        onRenameChange={setRenameValue}
                        onRenameSubmit={() => { setShowRenameEmoji(false); handleCategoryRenameSubmit(); }}
                        onRenameCancel={() => { setShowRenameEmoji(false); setRenamingCategoryId(null); }}
                        showRenameEmoji={showRenameEmoji}
                        renameEmojiBtnRef={renameEmojiBtnRef}
                        onOpenRenameEmoji={openRenameEmojiPicker}
                      >
                        {channels.map((ch, index) => {
                    const isText = ch.type === "text";
                    const chActive = isText
                      ? !serversOnly && ch.id === selectedChannelId
                      : ch.id === currentVoiceChannelId;
                    const readLocked = readLockedIds.has(ch.id);
                    const unread = readLocked ? 0 : unreadCounts[ch.id] ?? 0;
                    const participants = isText ? [] : voiceStates[ch.id] ?? [];
                    const isServerMuted = mutedServerIds.has(srvId);
                    const isChannelMuted = mutedChannelIds.has(ch.id);
                    const isEffectivelyMuted = isServerMuted || isChannelMuted;
                    const isVoiceLocked = !isText && !canConnectVoice(ch.id);
                    const tourTarget = channelTourTarget({
                      isText,
                      canSend: isText && canSendText(ch.id),
                      isVoiceLocked,
                      participants: participants.length,
                      userLimit: ch.user_limit,
                    });

                    return (
                      <ChannelItem
                        key={ch.id}
                        phone={serversOnly}
                        heading={serversOnly && isUncategorized && channels[index - 1]?.type !== ch.type
                          ? tCh(isText ? "textChannels" : "voiceChannels") : undefined}
                        participants={participants.length}
                        joining={joining === ch.id}
                        channel={ch}
                        isActive={chActive}
                        unread={unread}
                        isEffectivelyMuted={isEffectivelyMuted}
                        readLocked={readLocked}
                        isVoiceLocked={isVoiceLocked}
                        tourTarget={tourTarget}
                        voiceDropTarget={voiceDropTargetId === ch.id}
                        canManageChannels={canManageChannels}
                        isDragging={dragChannelIdRef.current === ch.id}
                        dropPos={dropIndicator?.channelId === ch.id ? dropIndicator.position : null}
                        onClick={(event) => {
                          if (preview || isVoiceLocked || readLocked) return;
                          if (isText) handleTextChannelClick(ch.id, ch.name, event.currentTarget);
                          else void handleVoiceChannelClick(ch.id, ch.name, event.currentTarget);
                        }}
                        onContextMenu={(e) => handleChannelContextMenu(e, ch)}
                        onDragStart={() => handleDragStart(ch.id, cg.category.id)}
                        onDragOver={(e) => handleChannelDragOver(e, ch.id, ch.type)}
                        onDragLeave={handleChannelDragLeave}
                        onDrop={(e) => handleChannelDrop(e, ch.id, cg.category.id)}
                        onDragEnd={handleDragEnd}
                        isRenaming={!serversOnly && renamingChannelId === ch.id}
                        renameValue={renameValue}
                        onRenameChange={setRenameValue}
                        onRenameSubmit={() => { setShowRenameEmoji(false); handleChannelRenameSubmit(); }}
                        onRenameCancel={() => { setShowRenameEmoji(false); setRenamingChannelId(null); }}
                        showRenameEmoji={showRenameEmoji}
                        renameEmojiBtnRef={renameEmojiBtnRef}
                        onOpenRenameEmoji={openRenameEmojiPicker}
                      >
                        {!isText && participants.length > 0 && (
                          <VoiceParticipantList
                            phone={serversOnly}
                            participants={participants}
                            channelId={ch.id}
                            channelName={ch.name}
                            canMoveMembers={canMoveMembers}
                            draggingVoiceUserId={draggingVoiceUserId}
                            onDragStart={handleVoiceUserDragStart}
                            onDragEnd={handleVoiceUserDragEnd}
                            onContextMenu={setVoiceCtxMenu}
                            getActiveServerInfo={getActiveServerInfo}
                          />
                        )}
                      </ChannelItem>
                    );
                  })}
                </CategoryItem>
              );
            })}
          </>;
        }}
      />
  );

  return (
    <div className={serversOnly ? "phone-servers" : desktop ? "sidebar-pages" : "ch-tree"}>
      {desktop ? desktop.renderPages({ friends, chats, servers: serverList }) : (
        <>
          {!serversOnly && friends}
          {!serversOnly && chats}
          {serverList}
        </>
      )}

      {/* Add Server Modal */}
      {showAddServer && (
        <AddServerModal
          onEntered={serversOnly ? openMobileServer : undefined}
          onClose={() => setShowAddServer(false)}
        />
      )}

      {/* User Profile Card (shared between FriendsSection / DMSection / voice participants) */}
      {userCardTarget && (
        <MemberCard
          user={userCardTarget.user}
          position={{ top: userCardTarget.top, left: userCardTarget.left }}
          onClose={() => setUserCardTarget(null)}
        />
      )}

      {/* Mute Duration Picker */}
      {mutePicker && servers.some((s) => s.id === mutePicker.serverId) && (
        <MuteDurationPicker
          phone={serversOnly}
          serverId={mutePicker.serverId}
          x={mutePicker.x}
          y={mutePicker.y}
          onClose={() => setMutePicker(null)}
        />
      )}

      {/* Invite Friends Modal */}
      {inviteTarget && servers.some((s) => s.id === inviteTarget.serverId) && (
        <InviteFriendsModal
          serverId={inviteTarget.serverId}
          serverName={inviteTarget.serverName}
          onClose={() => setInviteTarget(null)}
        />
      )}

      {/* Voice User Context Menu */}
      {voiceCtxMenu && (
        <VoiceUserContextMenu
          userId={voiceCtxMenu.userId}
          username={voiceCtxMenu.username}
          displayName={voiceCtxMenu.displayName}
          avatarUrl={voiceCtxMenu.avatarUrl}
          position={{ x: voiceCtxMenu.x, y: voiceCtxMenu.y }}
          onClose={() => setVoiceCtxMenu(null)}
        />
      )}

      {/* Create Channel/Category Modal */}
      {createServerId && createServerId === activeServerId && canManageChannels && (
        <CreateChannelModal
          onClose={() => setCreateServerId(null)}
          defaultMode={createModalMode}
          defaultCategoryId={createModalCategoryId}
        />
      )}

      {serversOnly ? (
        menuTarget && (catMenuState.isOpen || chMenuState.isOpen) && (
          <PhoneActionSheet title={menuTarget.title}
            items={catMenuState.isOpen ? catMenuState.items : chMenuState.items}
            onClose={catMenuState.isOpen ? closeCatMenu : closeChMenu} />
        )
      ) : (
        <>
          <ContextMenu state={catMenuState} onClose={closeCatMenu} />
          <ContextMenu state={chMenuState} onClose={closeChMenu} />
        </>
      )}

      {/* Channel Mute Duration Picker */}
      {channelMutePicker && hasChannel(channelMutePicker.channelId) && (
        <ChannelMuteDurationPicker
          phone={serversOnly}
          channelId={channelMutePicker.channelId}
          x={channelMutePicker.x}
          y={channelMutePicker.y}
          onClose={() => setChannelMutePicker(null)}
        />
      )}

      {serversOnly && canManageChannels && (renamingChannelId || renamingCategoryId) && (
        <Modal isOpen onClose={cancelRename} title={tCh(renamingChannelId ? "renameChannel" : "renameCategory")}>
          <form className="add-server-field" onSubmit={(event) => {
            event.preventDefault();
            if (renamingChannelId) void handleChannelRenameSubmit();
            else void handleCategoryRenameSubmit();
          }}>
            <input className="add-server-input" autoFocus maxLength={50} value={renameValue}
              aria-label={tCh(renamingChannelId ? "renameChannel" : "renameCategory")}
              onChange={(event) => setRenameValue(event.target.value)} />
            <button type="submit" className="add-server-btn-primary" disabled={!renameValue.trim()}>
              {tCh("common:save")}
            </button>
          </form>
        </Modal>
      )}

      {/* Channel Permission Modal */}
      {permModalChannel && canManageChannels && hasChannel(permModalChannel.id) && (
        <Modal
          isOpen
          onClose={() => setPermModalChannel(null)}
          title={tCh("channelPermissions")}
        >
          <ChannelPermissionEditor channel={permModalChannel} />
        </Modal>
      )}

      {/* Emoji picker — portaled to body to escape sidebar overflow:hidden */}
      {showRenameEmoji && emojiPickerPos && createPortal(
        <div
          className="ch-tree-rename-picker-portal"
          style={{ position: "fixed", top: emojiPickerPos.top, left: emojiPickerPos.left, zIndex: 9999 }}
        >
          <EmojiPicker
            toggle={renameEmojiBtnRef}
            onSelect={(emoji) => {
              setRenameValue((prev) => {
                const next = prev + emoji;
                return [...next].length <= 50 ? next : prev;
              });
              setShowRenameEmoji(false);
            }}
            onClose={() => setShowRenameEmoji(false)}
          />
        </div>,
        document.body
      )}
    </div>
  );
}

export default ChannelTree;
