import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";

type VoiceParticipantLiveProps = {
  userId: string;
  /** Use the icon control in the strip and camera overlays. */
  compact?: boolean;
};

const MONITOR = (
  <>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </>
);

export function ShareViewers({ userId }: { userId: string }) {
  const { t } = useTranslation("voice");
  const viewers = useVoiceStore((s) => s.screenShareViewers[userId] ?? 0);
  if (!viewers) return null;
  return (
    <span className="vp-live-viewers" title={t("streamViewers", { count: viewers })}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      {viewers}
    </span>
  );
}

function VoiceParticipantLive({ userId, compact = false }: VoiceParticipantLiveProps) {
  const { t } = useTranslation("voice");
  const isWatching = useVoiceStore((s) => s.watchingScreenShares[userId] ?? false);
  const toggleWatchScreenShare = useVoiceStore((s) => s.toggleWatchScreenShare);
  const label = isWatching ? t("stopWatching") : t("watchScreenShare");
  const isIcon = compact || isWatching;

  return (
    <div className="vp-live">
      {!compact && <ShareViewers userId={userId} />}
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
