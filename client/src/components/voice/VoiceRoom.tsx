/**
 * VoiceRoom — Visual component for the voice channel.
 *
 * Layout:
 * - Default: voice content fills the area (participant grid + screen share).
 * - Control bar (bottom) carries the user bar's call controls for a closed sidebar or drawer, and
 *   the chat toggle: an ephemeral chat panel side-by-side on the right, or on a phone a full-height
 *   panel over the room (MobileVoiceChat).
 *
 * Chat reuses Message/MessageInput/MessageList via VoiceChatProvider — no
 * duplicated UI. Voice-specific features (reactions/reply/pin/mentions) are
 * gated off in shared components via mode === "voice".
 *
 * LiveKit connection is managed by VoiceProvider at AppLayout level.
 */

import { useState } from "react";
import { useVoiceStore } from "../../stores/voiceStore";
import { useChannelStore } from "../../stores/channelStore";
import { useTranslation } from "react-i18next";
import VoiceParticipantGrid from "./VoiceParticipantGrid";
import VoiceConnectionStatus from "./VoiceConnectionStatus";
import VoiceControlBar from "./VoiceControlBar";
import { useControlBarFloats } from "../../hooks/useControlBarFloats";
import { useIsMobile } from "../../hooks/useMediaQuery";
import ScreenShareView from "./ScreenShareView";
import VoiceChatProvider from "./VoiceChatProvider";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import MobileVoiceChat from "./MobileVoiceChat";

function VoiceRoom() {
  const { t } = useTranslation("voice");
  const livekitUrl = useVoiceStore((s) => s.livekitUrl);
  const livekitToken = useVoiceStore((s) => s.livekitToken);
  const currentVoiceChannelId = useVoiceStore((s) => s.currentVoiceChannelId);
  const channelName = useChannelStore((s) => {
    if (!currentVoiceChannelId) return "";
    for (const cg of s.categories) {
      const ch = cg.channels.find((c) => c.id === currentVoiceChannelId);
      if (ch) return ch.name;
    }
    return "";
  });
  const [chatOpen, setChatOpen] = useState(false);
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
  const isChatOpen = chatOpen && !!currentVoiceChannelId;
  const chatVisible = isChatOpen && !isMobile;
  const mobileChatOpen = isChatOpen && isMobile;
  const chatControl = { isOpen: isChatOpen, onToggle: () => setChatOpen((v) => !v) };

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
      {mobileChatOpen && currentVoiceChannelId && (
        <MobileVoiceChat channelId={currentVoiceChannelId} channelName={channelName} onClose={() => setChatOpen(false)} />
      )}
      {chatVisible && currentVoiceChannelId && (
        <div className="voice-room-chat">
          <VoiceChatProvider channelId={currentVoiceChannelId} channelName={channelName}>
            <MessageList />
            <MessageInput openSearch={() => {}} />
          </VoiceChatProvider>
        </div>
      )}
    </div>
  );
}

export default VoiceRoom;
