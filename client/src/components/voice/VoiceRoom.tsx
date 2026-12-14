/**
 * VoiceRoom — Visual component for the voice channel.
 *
 * Layout:
 * - Default: voice content fills the area (participant grid + screen share).
 * - Control bar (bottom) carries the user bar's call controls for a closed sidebar or drawer, and
 *   the chat toggle: an ephemeral chat panel side-by-side on the right, or on a phone a full-height
 *   panel over the room (VoiceChatPanel).
 *
 * LiveKit connection is managed by VoiceProvider at AppLayout level.
 */

import { useState } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { channelNameIn, useChannelStore } from "../../stores/channelStore";
import { useTranslation } from "react-i18next";
import VoiceParticipantGrid from "./VoiceParticipantGrid";
import VoiceConnectionStatus from "./VoiceConnectionStatus";
import VoiceControlBar from "./VoiceControlBar";
import { useControlBarFloats } from "../../hooks/useControlBarFloats";
import { useIsMobile } from "../../hooks/useMediaQuery";
import ScreenShareView from "./ScreenShareView";
import VoiceChatPanel from "./VoiceChatPanel";

function VoiceRoom() {
  const { t } = useTranslation("voice");
  const livekitUrl = useVoiceStore((s) => s.livekitUrl);
  const livekitToken = useVoiceStore((s) => s.livekitToken);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const serverId = useVoiceStore((s) => s.currentVoiceServerId);
  const channelName = useChannelStore((s) =>
    channelNameIn((serverId && s.categoriesByServer[serverId]) || s.categories, currentVoiceChannelId));
  const [chatChannel, setChatChannel] = useState<string | null>(null);
  if (chatChannel && chatChannel !== currentVoiceChannelId) setChatChannel(null);
  const controlBarFloats = useControlBarFloats();
  // A phone has no width for the split view; its chat opens over the room instead.
  const isMobile = useIsMobile();

  if (!livekitUrl || !livekitToken) {
    return (
      <div className="voice-room-loading">
        <p>{t("connectingToVoice")}</p>
      </div>
    );
  }

  // Apply split only when we'll actually render the chat panel — otherwise the
  // split CSS leaves a 50% empty area next to the voice grid.
  const isChatOpen = !!currentVoiceChannelId && chatChannel === currentVoiceChannelId;
  const chatVisible = isChatOpen && !isMobile;
  const mobileChatOpen = isChatOpen && isMobile;
  const chatControl = { isOpen: isChatOpen, onToggle: () => setChatChannel(isChatOpen ? null : currentVoiceChannelId) };

  return (
    <div className={`voice-room${chatVisible ? " split" : ""}${mobileChatOpen ? " mobile-chat-open" : ""}`}>
      <div className="voice-room-content">
        <VoiceConnectionStatus />
        <ScreenShareView />
        {/* Floating: anchored to the stream's bottom edge, so the strip below stays uncovered. */}
        {controlBarFloats && (
          <div className="vcb-anchor">
            <VoiceControlBar floats chat={chatControl} />
          </div>
        )}
        <VoiceParticipantGrid />
        {!controlBarFloats && <VoiceControlBar floats={false} chat={chatControl} />}
      </div>
      {isChatOpen && currentVoiceChannelId && (
        <VoiceChatPanel key={currentVoiceChannelId} mobile={isMobile} channelId={currentVoiceChannelId}
          channelName={channelName || t("ongoingCall")} onClose={() => setChatChannel(null)} />
      )}
    </div>
  );
}

export default VoiceRoom;
