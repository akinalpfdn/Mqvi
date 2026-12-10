/**
 * MobileVoiceChat — the voice channel's chat on a phone: a full-height panel over the room, opened
 * from the control bar. Full height rather than a half sheet because with the keyboard up a half
 * sheet leaves two or three lines of messages. Voice keeps running underneath; closing it (or the
 * Android back gesture) returns to the room. It lives inside #root, so the keyboard inset that
 * shrinks the app shrinks it too.
 */

import { useTranslation } from "react-i18next";
import VoiceChatProvider from "./VoiceChatProvider";
import MessageList from "../chat/MessageList";
import MessageInput from "../chat/MessageInput";
import { useBackHandler } from "../../hooks/useBackHandler";

type MobileVoiceChatProps = {
  channelId: string;
  channelName: string;
  onClose: () => void;
};

function MobileVoiceChat({ channelId, channelName, onClose }: MobileVoiceChatProps) {
  const { t } = useTranslation("common");
  useBackHandler(onClose);

  return (
    <div className="vr-mobile-chat" role="dialog" aria-label={channelName}>
      <div className="vr-mobile-chat-header">
        <span className="vr-mobile-chat-title">{channelName}</span>
        <button type="button" className="vr-mobile-chat-close" onClick={onClose} aria-label={t("close")} title={t("close")}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <VoiceChatProvider channelId={channelId} channelName={channelName}>
        <MessageList />
        <MessageInput openSearch={() => {}} />
      </VoiceChatProvider>
    </div>
  );
}

export default MobileVoiceChat;
