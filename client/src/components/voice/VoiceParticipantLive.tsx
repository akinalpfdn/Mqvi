/**
 * VoiceParticipantLive — on the tile of someone sharing their screen: the button that starts or stops
 * watching, and the viewer count. Always visible, so a share is noticed with the sidebar closed; the
 * button itself says there is a stream, so there is no separate LIVE badge (user decision). Watching goes through the same store action as the sidebar's stream icon, and
 * like it is offered on your own share too (to see what you are sending).
 */

import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";

type VoiceParticipantLiveProps = {
  userId: string;
};

function VoiceParticipantLive({ userId }: VoiceParticipantLiveProps) {
  const { t } = useTranslation("voice");
  const isWatching = useVoiceStore((s) => s.watchingScreenShares[userId] ?? false);
  const viewers = useVoiceStore((s) => s.screenShareViewers[userId] ?? 0);
  const toggleWatchScreenShare = useVoiceStore((s) => s.toggleWatchScreenShare);

  return (
    <div className="vp-live">
      {viewers > 0 && (
        <span className="vp-live-viewers" title={t("streamViewers", { count: viewers })}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          {viewers}
        </span>
      )}
      <button
        type="button"
        className={isWatching ? "vp-stop-watch" : "ub-game-btn"}
        onClick={(e) => {
          // The tile behind starts watching on a click too; one click must not count twice.
          e.stopPropagation();
          toggleWatchScreenShare(userId);
        }}
        title={isWatching ? t("stopWatching") : undefined}
        aria-label={isWatching ? t("stopWatching") : undefined}
      >
        {isWatching ? (
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 17v4M9.5 7.5l5 5M14.5 7.5l-5 5" />
          </svg>
        ) : (
          t("watchScreenShare")
        )}
      </button>
    </div>
  );
}

export default VoiceParticipantLive;
