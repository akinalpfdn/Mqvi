/**
 * OngoingCallBar — on a phone, the call in progress while its screen is not the one shown: mute on
 * the left, name and running time in the middle (tap to go back to the call), hang up on the right.
 * It sits in the layout's flow, so the page below moves down rather than being covered. A DM call
 * comes first; it leaves channel voice as it starts, so the two are never up together.
 */

import VoiceChatBadge from "../voice/VoiceChatBadge";
import { useVoiceUnread } from "../../stores/voiceMessageStore";
import MediaToggleIcon from "../voice/controls/MediaToggleIcon";
import { useTranslation } from "react-i18next";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { callTabOpens } from "../../hooks/useP2PCall";
import { useVoiceStore } from "../../stores/voiceStore";
import { useServerStore } from "../../stores/serverStore";
import { useChannelStore } from "../../stores/channelStore";
import { useAuthStore } from "../../stores/authStore";
import { useUIStore, type Tab } from "../../stores/uiStore";
import { useActiveMicMuted, useMicMissing } from "../../hooks/useActiveAudio";
import { DirectCallStatus, RoomStatus } from "./CallStatus";

type OngoingCallBarProps = {
  /** Acts on the live audio, a call's included (AppLayout's toggle). */
  onToggleMute: () => void;
  onDisconnect: () => void;
  enteringRoom?: string | null;
  onReturn?: () => void;
};

/** The tab that shows the call, wherever it is. */
function findCallTab(match: (tab: Tab) => boolean): { panelId: string; tab: Tab } | null {
  for (const [panelId, panel] of Object.entries(useUIStore.getState().panels)) {
    const tab = panel.tabs.find(match);
    if (tab) return { panelId, tab };
  }
  return null;
}

function OngoingCallBar({ onToggleMute, onDisconnect, onReturn, enteringRoom }: OngoingCallBarProps) {
  const { t } = useTranslation("voice");
  const myId = useAuthStore((s) => s.user?.id);
  // A call the user has not answered is not theirs yet: it rings, and the bar waits for the answer.
  const call = useP2PCallStore((s) => (s.activeCall && callTabOpens(s.activeCall, myId) ? s.activeCall : null));
  const joinId = useVoiceStore((s) => s.voiceJoinId);
  const endCall = useP2PCallStore((s) => s.endCall);
  const voiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const unread = useVoiceUnread(call ? null : voiceChannelId);
  const localMute = useActiveMicMuted();
  const restricted = useVoiceStore((s) => s.isServerMuted || s.isServerDeafened);
  const locked = !call && restricted;
  const system = useP2PCallStore((s) => call && s.systemMuted);
  const isMuted = locked || localMute;
  const isMissing = useMicMissing();
  const muteLabel = system ? t("systemMuted") : isMissing ? t("micNoAccess")
    : locked ? t("serverMuted") : isMuted ? t("unmute") : t("mute");
  const ringing = call?.status === "ringing";

  const matchCall = (tab: Tab): boolean =>
    call ? tab.type === "p2p" && tab.channelId === call.id : (tab.type === "voice" || tab.type === "screen") && tab.channelId === voiceChannelId;
  const onCallScreen = useUIStore((s) => {
    const panel = s.panels[s.activePanelId];
    const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
    return active ? matchCall(active) : false;
  });
  // The voice tab carries the channel's name even after the drawer moved to another server.
  const callTabLabel = useUIStore((s) => {
    for (const panel of Object.values(s.panels)) {
      const tab = panel.tabs.find(matchCall);
      if (tab) return tab.label;
    }
    return "";
  });
  // A recovered session can precede its tab. Look up its channel even on another server.
  const voiceChannelName = useChannelStore((s) => {
    if (!voiceChannelId) return "";
    for (const groups of Object.values(s.categoriesByServer)) {
      for (const group of groups) {
        const channel = group.channels.find((c) => c.id === voiceChannelId);
        if (channel) return channel.name;
      }
    }
    return "";
  });

  if (onCallScreen || (!call && (!voiceChannelId || voiceChannelId === enteringRoom))) return null;

  const name = call
    ? call.caller_id === myId
      ? call.receiver_display_name ?? call.receiver_username
      : call.caller_display_name ?? call.caller_username
    : callTabLabel || voiceChannelName || t("ongoingCall");

  function stillCurrent() {
    const active = useP2PCallStore.getState().activeCall;
    if (call) return active?.id === call.id && active.status === call.status;
    const voice = useVoiceStore.getState();
    return !(active && callTabOpens(active, myId)) &&
      voice.currentVoiceChannelId === voiceChannelId && voice.voiceJoinId === joinId;
  }

  function handleReturn() {
    if (!stillCurrent()) return;
    onReturn?.();
    const found = findCallTab(matchCall);
    const ui = useUIStore.getState();
    if (found) ui.setActiveTab(found.panelId, found.tab.id);
    else if (call) ui.openTab(call.id, "p2p", name);
    else if (voiceChannelId) {
      const voiceServerId = useVoiceStore.getState().currentVoiceServerId;
      const server = useServerStore.getState().servers.find((srv) => srv.id === voiceServerId);
      const serverInfo = server ? { serverId: server.id, serverName: server.name, serverIconUrl: server.icon_url } : undefined;
      ui.openTab(voiceChannelId, "voice", name, serverInfo);
    }
  }

  function handleHangUp() {
    if (!stillCurrent()) return;
    if (call) endCall();
    else onDisconnect();
  }

  return (
    <div key={call ? call.id : JSON.stringify([voiceChannelId, joinId])} className="ongoing-call-bar" role="region" aria-label={t("ongoingCall")}>
      <button
        type="button"
        className={`ocb-btn ocb-mute${isMuted ? " muted" : ""}`}
        disabled={locked || ringing || !!system}
        onClick={() => { if (stillCurrent()) onToggleMute(); }}
        aria-pressed={isMuted}
        aria-label={muteLabel}
        title={muteLabel}
      >
        <MediaToggleIcon kind="mic" off={isMuted} size={22} />
      </button>

      <button type="button" className="ocb-return" onClick={handleReturn} aria-label={t("returnToCall", { name })}
        aria-description={unread ? t("chatUnread", { count: unread }) : undefined}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.6a1 1 0 0 1-.25 1z" />
        </svg>
        <span className="ocb-info">
          <span className="ocb-name" dir="auto">{name}</span>
          <span className="ocb-status">
            {call ? <DirectCallStatus /> : voiceChannelId && <RoomStatus channelId={voiceChannelId} />}
          </span>
        </span>
        <VoiceChatBadge count={unread} />
      </button>

      <button
        type="button"
        className="ocb-btn ocb-hangup"
        onClick={handleHangUp}
        aria-label={t("endCall")}
        title={t("endCall")}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 8c-3.5 0-6.6 1.1-9 3a1 1 0 0 0 0 1.4l2.5 2.5a1 1 0 0 0 1.2.1c.8-.5 1.7-.9 2.7-1.1a1 1 0 0 0 .8-1v-2.8c.6-.1 1.2-.1 1.8-.1s1.2 0 1.8.1v2.8a1 1 0 0 0 .8 1c1 .2 1.9.6 2.7 1.1a1 1 0 0 0 1.2-.1L21 12.4a1 1 0 0 0 0-1.4c-2.4-1.9-5.5-3-9-3z" />
        </svg>
      </button>
    </div>
  );
}

export default OngoingCallBar;
