/**
 * AppLayout — Main layout with sidebar, split panes, and member list.
 *
 * Desktop:
 * ┌─────────┬──────────────────────┬─────────┐
 * │ Sidebar │ SplitPaneContainer   │ Members │
 * │ (240px) │ (flex-1, recursive)  │ (240px) │
 * └─────────┴──────────────────────┴─────────┘
 *
 * Mobile (<768px): MobileAppLayout with drawer sidebar/members.
 *
 * Single WS hook here — routes all events to stores.
 * Voice orchestration props passed down to Sidebar/UserBar.
 * Cascade refetch on server switch (channels, members, roles, readState).
 */

import { useEffect, useMemo, useRef, useCallback } from "react";
import { useIsMobile } from "../../hooks/useMediaQuery";
import SplitPaneContainer from "./SplitPaneContainer";
import MobileAppLayout from "./MobileAppLayout";
import MemberList from "./MemberList";
import Sidebar from "./Sidebar";
import DownloadPromptModal from "../shared/DownloadPromptModal";
import GuideBootstrap from "../guide/GuideBootstrap";
import GuideSpotlight from "../guide/GuideSpotlight";
import SettingsModal from "../settings/SettingsModal";
import VoiceProvider from "../voice/VoiceProvider";
import { useWebSocket } from "../../hooks/useWebSocket";
import { useVoice } from "../../hooks/useVoice";
import { useToggleActiveDeafen, useToggleActiveMute } from "../../hooks/useActiveAudio";
import { useVoiceSuspensionBlocker } from "../../hooks/useVoiceSuspensionBlocker";
import { useIdleDetection } from "../../hooks/useIdleDetection";
import { useVoiceActivityReporter } from "../../hooks/useVoiceActivityReporter";
import { useKeyboardShortcuts } from "../../hooks/useKeyboardShortcuts";
import { useStreamFocus } from "../../hooks/useStreamFocus";
import { useP2PCall } from "../../hooks/useP2PCall";
import { usePushNotifications } from "../../hooks/usePushNotifications";
import { useCallKit } from "../../hooks/useCallKit";
import { useE2EE } from "../../hooks/useE2EE";
import { useConversationCache } from "../../hooks/useConversationCache";
import { useE2EEStore } from "../../stores/e2eeStore";
import RecoveryPasswordPrompt from "../shared/RecoveryPasswordPrompt";
import IncomingCallOverlay from "../p2p/IncomingCallOverlay";
import P2PAudioSink from "../p2p/P2PAudioSink";
import QuickSwitcher from "../shared/QuickSwitcher";
import DiscoveryOverlay from "../discovery/DiscoveryOverlay";
import ScreenPicker from "../voice/ScreenPicker";
import AFKKickPopup from "../voice/AFKKickPopup";
import ConnectionBanner from "../shared/ConnectionBanner";
import ProfileCardHost from "../members/ProfileCardHost";
import { useAuthStore } from "../../stores/authStore";
import { isCapacitor, resolveAssetUrl } from "../../utils/constants";
import { resolveWallpaperBlobUrl } from "../../utils/wallpaperCache";
import { useServerStore } from "../../stores/serverStore";
import { useChannelStore } from "../../stores/channelStore";
import { useMemberStore } from "../../stores/memberStore";
import { useRoleStore } from "../../stores/roleStore";
import { useUIStore, type TabServerInfo } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { registerVoiceLeave } from "../../stores/shared/voiceControl";
import { useMessageStore } from "../../stores/messageStore";
import { useReadStateStore } from "../../stores/readStateStore";
import { useInviteStore } from "../../stores/inviteStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useSoundboardStore } from "../../stores/soundboardStore";
import { useNotificationBadge } from "../../hooks/useNotificationBadge";
import { useReviewPrompt } from "../../hooks/useReviewPrompt";
import { useVoiceTabCleanup } from "../../hooks/useVoiceTabCleanup";
import { ChatCommandActionsProvider } from "../../hooks/useChatCommandActions";
import VoiceActionsProvider from "../voice/VoiceActionsProvider";

function AppLayout() {
  const { sendTyping, sendDMTyping, sendPresenceUpdate, sendVoiceJoin, sendVoiceLeave, sendVoiceStateUpdate, sendWS, connectionStatus, reconnectAttempt } =
    useWebSocket();

  // Register for push notifications (mobile only; no-op on web/Electron).
  usePushNotifications();
  // iOS VoIP/CallKit bridge (no-op on other platforms).
  useCallKit();

  // Idle detection — auto-set "idle" after 5min inactivity
  useIdleDetection({ sendPresenceUpdate });

  // Voice AFK activity reporter — sends voice_activity ping while in voice
  useVoiceActivityReporter({ sendWS });


  // Electron taskbar badge for unread count
  useNotificationBadge();
  useReviewPrompt();

  // E2EE device identity check + key init
  useE2EE();
  // Recent conversations kept on the device (native apps only)
  useConversationCache();
  const showRecoveryPrompt = useE2EEStore((s) => s.showRecoveryPrompt);

  // Blur + transparent classes are applied at App root level so they also
  // affect pre-auth pages. Wallpaper stays here because it depends on auth
  // (user.wallpaper_url) and must not leak to login screens.
  const wallpaperUrl = useAuthStore((s) => s.user?.wallpaper_url ?? null);
  const wallpaperEnabled = useSettingsStore((s) => s.wallpaperEnabled);
  const pendingWallpaperPreviewUrl = useSettingsStore((s) => s.pendingWallpaperPreviewUrl);
  useEffect(() => {
    const body = document.body;
    body.classList.toggle("show-wallpaper", wallpaperEnabled || !!pendingWallpaperPreviewUrl);
    const remoteUrl = wallpaperEnabled && wallpaperUrl ? resolveAssetUrl(wallpaperUrl) : null;
    const showCustomWallpaper = (url: string) =>
      body.style.setProperty("--custom-wallpaper", `var(--wallpaper-shade), url("${url}") center / cover no-repeat`);
    let loadedUrl: string | null = null;
    let cancelled = false;

    if (pendingWallpaperPreviewUrl) {
      showCustomWallpaper(pendingWallpaperPreviewUrl);
    } else if (remoteUrl) {
      resolveWallpaperBlobUrl(remoteUrl).then((blobUrl) => {
        if (!blobUrl) return;
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        loadedUrl = blobUrl;
        showCustomWallpaper(blobUrl);
      });
    }

    return () => {
      cancelled = true;
      body.classList.remove("show-wallpaper");
      body.style.removeProperty("--custom-wallpaper");
      if (loadedUrl) URL.revokeObjectURL(loadedUrl);
    };
  }, [wallpaperUrl, wallpaperEnabled, pendingWallpaperPreviewUrl]);

  const activeServerId = useServerStore((s) => s.activeServerId);
  const servers = useServerStore((s) => s.servers);
  const fetchActiveServer = useServerStore((s) => s.fetchActiveServer);
  const fetchChannels = useChannelStore((s) => s.fetchChannels);
  const fetchMembers = useMemberStore((s) => s.fetchMembers);
  const fetchRoles = useRoleStore((s) => s.fetchRoles);
  const fetchUnreadCounts = useReadStateStore((s) => s.fetchUnreadCounts);
  const selectedChannelId = useChannelStore((s) => s.selectedChannelId);
  const categories = useChannelStore((s) => s.categories);
  const layout = useUIStore((s) => s.layout);
  const openTab = useUIStore((s) => s.openTab);
  const discoveryOpen = useUIStore((s) => s.discoveryOpen && !s.singleConversation);

  // Prevents duplicate auto-tab-open; reset on server switch
  const autoOpenedRef = useRef(false);

  // Clear and refetch all server-scoped stores
  const cascadeRefetch = useCallback(() => {
    const serverId = useServerStore.getState().activeServerId;

    // Paint channels from cache (covers server changes that didn't go through setActiveServer —
    // initial load, create, join). readState is global, no clear needed.
    useChannelStore.getState().hydrateFromCache();
    useInviteStore.getState().clearForServerSwitch();
    useSoundboardStore.getState().clearForServerSwitch();

    // Reset auto-open flag for new server
    autoOpenedRef.current = false;

    // Fetch new server data
    fetchActiveServer();
    fetchChannels();
    if (serverId) {
      fetchMembers(serverId);
      fetchRoles(serverId);
      fetchUnreadCounts(serverId);
    }
  }, [fetchActiveServer, fetchChannels, fetchMembers, fetchRoles, fetchUnreadCounts]);

  // Cascade refetch on server change (deduplicated via prevServerRef)
  const prevServerRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeServerId === prevServerRef.current) return;
    prevServerRef.current = activeServerId;
    if (activeServerId) {
      cascadeRefetch();
    }
  }, [activeServerId, cascadeRefetch]);

  // Auto-open the first selected channel as a UI tab after channels load
  useEffect(() => {
    // On phones server selection opens the channel list. Only a tap opens a conversation.
    if (useUIStore.getState().singleConversation || !selectedChannelId || autoOpenedRef.current) return;
    if (categories.length === 0) return;

    const channel = categories
      .flatMap((cg) => cg.channels)
      .find((ch) => ch.id === selectedChannelId);

    if (channel) {
      // Attach server info to tab for multi-server context
      let serverInfo: TabServerInfo | undefined;
      if (activeServerId) {
        const srv = servers.find((s) => s.id === activeServerId);
        if (srv) {
          serverInfo = { serverId: srv.id, serverName: srv.name, serverIconUrl: srv.icon_url };
        }
      }
      openTab(
        channel.id,
        channel.type === "text" ? "text" : "voice",
        channel.name,
        serverInfo
      );
      autoOpenedRef.current = true;
    }
  }, [selectedChannelId, categories, openTab, activeServerId, servers]);

  // Auto-mark-read when switching channels
  useEffect(() => {
    if (!selectedChannelId || useUIStore.getState().singleConversation) return;

    const messages = useMessageStore.getState().messagesByChannel[selectedChannelId];
    if (messages && messages.length > 0) {
      const lastMessage = messages[messages.length - 1];
      useReadStateStore.getState().markAsRead(selectedChannelId, lastMessage.id);
    } else {
      // Messages not loaded yet — still clear local badge
      useReadStateStore.getState().clearUnread(selectedChannelId);
    }
  }, [selectedChannelId]);

  const { joinVoice, leaveVoice, toggleMute: toggleVoiceMute, toggleDeafen: toggleVoiceDeafen, toggleScreenShare } = useVoice({
    sendVoiceJoin,
    sendVoiceLeave,
    sendVoiceStateUpdate,
  });
  // Every mute and deafen control below (user bar, shortcuts, /mute, /deafen) acts on the live
  // audio: a call's too.
  const toggleMute = useToggleActiveMute(toggleVoiceMute);
  const toggleDeafen = useToggleActiveDeafen(toggleVoiceDeafen);

  // Hold off OS app suspension for as long as the user is in a call (Electron only).
  useVoiceSuspensionBlocker();

  // Global keyboard shortcuts
  useKeyboardShortcuts({ toggleMute, toggleDeafen });

  // P2P call lifecycle
  useP2PCall();

  // ─── Voice ↔ Tab sync ───

  // Register leaveVoice so uiStore.closeTab can trigger voice disconnect
  useEffect(() => {
    useVoiceStore.getState().registerOnLeave(leaveVoice);
    // A starting call needs the audio session channel voice is holding.
    registerVoiceLeave(() => {
      if (useVoiceStore.getState().currentVoiceChannelId) leaveVoice();
    });
    return () => {
      useVoiceStore.getState().registerOnLeave(null);
      registerVoiceLeave(null);
    };
  }, [leaveVoice]);

  // Register sendWS for deep components (e.g. VoiceUserContextMenu) to avoid prop drilling
  useEffect(() => {
    useVoiceStore.getState().registerWsSend(sendWS);
    return () => {
      useVoiceStore.getState().registerWsSend(null);
    };
  }, [sendWS]);

  useVoiceTabCleanup();

  // Voice channel change -> refetch channel list
  // (hidden channels may become visible via voice-connected override, or vice versa)
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const prevVoiceChannelRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const prev = prevVoiceChannelRef.current;
    prevVoiceChannelRef.current = currentVoiceChannelId;

    // Skip initial mount — cascadeRefetch handles it
    if (prev === undefined) return;

    // Refetch channels on voice channel change
    if (prev !== currentVoiceChannelId) {
      fetchChannels();
    }
  }, [currentVoiceChannelId, fetchChannels]);

  // ─── Responsive layout ───
  const isMobile = useIsMobile();
  // Side panels close while a stream is watched, if the user opted in (desktop only).
  useStreamFocus(!isMobile);

  // Stable sidebar props shared by desktop and mobile layouts
  const sidebarProps = useMemo(
    () => ({
      onJoinVoice: joinVoice,
      onToggleMute: toggleMute,
      onToggleDeafen: toggleDeafen,
      onToggleScreenShare: toggleScreenShare,
      onDisconnect: leaveVoice,
    }),
    [joinVoice, toggleMute, toggleDeafen, toggleScreenShare, leaveVoice]
  );

  // The voice room's control bar acts exactly as the sidebar does.
  const voiceActions = useMemo(
    () => ({ toggleMute, toggleDeafen, toggleScreenShare, leaveVoice }),
    [toggleMute, toggleDeafen, toggleScreenShare, leaveVoice]
  );

  const chatCommandActions = useMemo(
    () => ({
      sendPresenceUpdate,
      toggleMute,
      toggleDeafen,
    }),
    [sendPresenceUpdate, toggleMute, toggleDeafen]
  );

  // Shared overlays rendered in both mobile and desktop layouts
  const overlays = (
    <>
      {/* Connection status banner — not in the mobile app (phone or tablet: a tablet gets the
          desktop layout, so the layout width alone is not the test) nor in a narrow layout. The
          connection drops constantly there and comes back by itself; a failed send already says
          so on its own bubble. */}
      {!isMobile && !isCapacitor() && <ConnectionBanner status={connectionStatus} reconnectAttempt={reconnectAttempt} />}

      {/* Settings modal */}
      <SettingsModal />

      {/* One-time welcome modal for new users */}
      <GuideBootstrap />
      <GuideSpotlight />

      {/* One-time download prompt for web users */}
      <DownloadPromptModal />

      {/* Quick Switcher (Ctrl+K) */}
      <QuickSwitcher />

      {/* Public server discovery (mounts only while open) */}
      {discoveryOpen && <DiscoveryOverlay />}

      {/* P2P incoming call overlay */}
      <IncomingCallOverlay />

      {/* P2P remote audio — app-level so it survives tab switches (P2PCallScreen unmounts) */}
      <P2PAudioSink />

      {/* Electron screen picker */}
      <ScreenPicker />

      {/* AFK kick popup — manual dismiss only */}
      <AFKKickPopup />

      {/* Profile card opened from any other user's avatar */}
      <ProfileCardHost />

      {/* E2EE recovery password prompt (non-blocking — shown when E2EE is active) */}
      {showRecoveryPrompt && <RecoveryPasswordPrompt />}
    </>
  );

  // Mobile layout
  if (isMobile) {
    const mobileContent = (
      <VoiceProvider>
        <ChatCommandActionsProvider value={chatCommandActions}>
          <VoiceActionsProvider value={voiceActions}>
            <MobileAppLayout
              sidebarProps={sidebarProps}
              sendTyping={sendTyping}
              sendDMTyping={sendDMTyping}
            />
          </VoiceActionsProvider>
        </ChatCommandActionsProvider>
        {overlays}
      </VoiceProvider>
    );

    return mobileContent;
  }

  // Desktop layout
  const desktopContent = (
    <div className="mqvi-app">
      {/* Sidebar */}
      <Sidebar {...sidebarProps} />

      {/* VoiceProvider wraps body — keeps LiveKit connection alive across tab switches */}
      <VoiceProvider>
        <ChatCommandActionsProvider value={chatCommandActions}>
          <VoiceActionsProvider value={voiceActions}>
            <div className="app-body">
              {/* Main content area */}
              <div className="main-area">
                <SplitPaneContainer
                  node={layout}
                  sendTyping={sendTyping}
                  sendDMTyping={sendDMTyping}
                />

                {/* Member list panel */}
                <MemberList />
              </div>
            </div>
          </VoiceActionsProvider>
        </ChatCommandActionsProvider>
      </VoiceProvider>

      {overlays}
    </div>
  );

  return desktopContent;
}

export default AppLayout;
