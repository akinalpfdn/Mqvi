/** InviteCard — Rich preview card for invite links in messages. Fetches server info and handles join. */

import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { CopyFeedback } from "../shared/CopyFeedback";
import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useServerStore } from "../../stores/serverStore";
import { openMobileServer } from "../../stores/shared/mobileServer";
import { useUIStore } from "../../stores/uiStore";
import { useToastStore } from "../../stores/toastStore";
import { resolveAssetUrl, getInviteUrl, copyToClipboard } from "../../utils/constants";
import { getInvitePreview, type InvitePreview } from "../../api/invites";
import Avatar from "../shared/Avatar";

type InviteCardProps = {
  code: string;
};

function InviteCard({ code }: InviteCardProps) {
  const { t } = useTranslation("servers");
  const addToast = useToastStore((s) => s.addToast);
  const [isJoining, setIsJoining] = useState(false);
  const [joined, setJoined] = useState(false);
  const [pending, setPending] = useState(false);

  /** Preview data — null if not loaded yet or invalid code */
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewLoaded, setPreviewLoaded] = useState(false);

  // Fetch preview on mount
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const res = await getInvitePreview(code);
      if (cancelled) return;
      if (res.success && res.data) {
        setPreview(res.data);
      }
      setPreviewLoaded(true);
    }
    load();
    return () => { cancelled = true; };
  }, [code]);

  const { copied, beginCopy } = useCopyFeedback();
  async function handleCopy() {
    const done = beginCopy();
    try {
      await copyToClipboard(getInviteUrl(code));
      done();
      addToast("success", t("inviteLinkCopied"));
    } catch {
      addToast("error", t("inviteCopyFailed"));
    }
  }

  async function handleJoin(event: React.MouseEvent<HTMLButtonElement>) {
    const ui = useUIStore.getState();
    const phone = ui.singleConversation;
    const source = ui.panels[ui.activePanelId]?.activeTabId;
    if (isJoining || joined || pending) return;
    const button = event.currentTarget;
    setIsJoining(true);

    const result = await useServerStore.getState().joinServer(code, false);
    if (!button.isConnected) return;
    setIsJoining(false);
    if (result.status === "pending") {
      addToast("info", t("joinRequestSent"));
      setPending(true);
    } else if (result.status === "joined") {
      const { server } = result;
      if (!phone) useServerStore.getState().acceptMembership(server, true);
      const current = useUIStore.getState();
      if (phone && current.singleConversation && source && current.panels[current.activePanelId]?.activeTabId === source) {
        current.backFromMobileTab(source);
        openMobileServer(server.id);
      }
      setJoined(true);
      addToast("success", t("serverJoined"));
    } else if (result.reason === "member") {
      addToast("info", t("alreadyMember"));
    } else if (result.reason !== "stale") {
      addToast("error", t("inviteExpired"));
    }
  }

  // Minimal skeleton until preview loads
  if (!previewLoaded) {
    return (
      <span className="invite-card">
        <span className="invite-card-info">
          <span className="invite-card-name">...</span>
        </span>
      </span>
    );
  }

  return (
    <span className="invite-card" onClick={(e) => e.stopPropagation()}>
      {/* Server icon */}
      <span className="invite-card-icon">
        {preview?.server_icon_url ? (
          <img
            src={resolveAssetUrl(preview.server_icon_url)}
            alt={preview.server_name}
            className="invite-card-img"
          />
        ) : (
          <Avatar
            name={preview?.server_name ?? "?"}
            size={36}
          />
        )}
      </span>

      {/* Server info */}
      <span className="invite-card-info">
        <span className="invite-card-name">
          {preview?.server_name ?? t("inviteFriends")}
        </span>
        <span className="invite-card-meta">
          {preview
            ? t("memberCount", { count: preview.member_count })
            : code}
        </span>
      </span>

      {/* Actions: copy link + join */}
      <span className="invite-card-actions">
        <button
          className="invite-card-copy"
          onClick={handleCopy}
          aria-label={t("copyInviteLink")}
          title={t("copyInviteLink")}
        >
          <CopyFeedback copied={copied}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
            </svg>
          </CopyFeedback>
        </button>
        <button
          className="invite-card-btn"
          onClick={handleJoin}
          disabled={isJoining || joined || pending}
        >
          {joined
            ? "\u2713"
            : pending
              ? t("joinRequestPendingTitle")
              : isJoining
                ? "..."
                : t("discovery:join")}
        </button>
      </span>
    </span>
  );
}

export default InviteCard;
