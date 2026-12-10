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
  /** The strip under a watched stream: icon buttons beside the avatar, to save height. */
  compact?: boolean;
};

const MONITOR = (
  <>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </>
);

function VoiceParticipantLive({ userId, compact = false }: VoiceParticipantLiveProps) {
  const { t } = useTranslation("voice");
  const isWatching = useVoiceStore((s) => s.watchingScreenShares[userId] ?? false);
  const viewers = useVoiceStore((s) => s.screenShareViewers[userId] ?? 0);
  const toggleWatchScreenShare = useVoiceStore((s) => s.toggleWatchScreenShare);
  const label = isWatching ? t("stopWatching") : t("watchScreenShare");
  const isIcon = compact || isWatching;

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
        className={isWatching ? "vp-stop-watch" : isIcon ? "vp-start-watch" : "ub-game-btn"}
        onClick={(e) => {
          // A press here belongs to this button only, never to the tile around it.
          e.stopPropagation();
          toggleWatchScreenShare(userId);
        }}
        title={isIcon ? label : undefined}
        aria-label={isIcon ? label : undefined}
      >
        {isIcon ? (
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {MONITOR}
            {isWatching ? <path d="M9.5 7.5l5 5M14.5 7.5l-5 5" /> : <path d="M10 7.5v5l4-2.5z" />}
          </svg>
        ) : (
          label
        )}
      </button>
    </div>
  );
}

export default VoiceParticipantLive;
