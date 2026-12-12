/**
 * ServerModerationIcons — the server deafen and server mute marks shown next to a member, in voice
 * rows and in the member list alike.
 */

import { useTranslation } from "react-i18next";

type ServerModerationIconsProps = {
  isServerMuted: boolean;
  isServerDeafened: boolean;
};

function ServerModerationIcons({ isServerMuted, isServerDeafened }: ServerModerationIconsProps) {
  const { t } = useTranslation("voice");

  return (
    <>
      {isServerDeafened && (
        <svg className="ch-tree-vu-icon ch-tree-vu-server-deafen" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-label={t("serverDeafened")}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18" />
        </svg>
      )}
      {isServerMuted && (
        <svg className="ch-tree-vu-icon ch-tree-vu-server-mute" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-label={t("serverMuted")}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4M12 15a3 3 0 003-3V5a3 3 0 00-6 0v7a3 3 0 003 3z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18" />
        </svg>
      )}
    </>
  );
}

export default ServerModerationIcons;
