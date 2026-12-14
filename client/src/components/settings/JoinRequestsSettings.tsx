/** JoinRequestsSettings — approve/reject pending join requests (PermApproveMembers). */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToastStore } from "../../stores/toastStore";
import { useServerStore } from "../../stores/serverStore";
import { useJoinRequestStore } from "../../stores/joinRequestStore";
import { listJoinRequests } from "../../api/joinRequests";
import type { JoinRequest } from "../../types";
import { resolveAssetUrl } from "../../utils/constants";
import UserAvatarButton from "../shared/UserAvatarButton";
import { identityToUser } from "../../utils/identityUser";

function JoinRequestsSettings() {
  const serverId = useServerStore((s) => s.activeServerId);
  return serverId ? <ServerRequests key={serverId} activeServerId={serverId} /> : null;
}

function ServerRequests({ activeServerId }: { activeServerId: string }) {
  const { t } = useTranslation("settings");
  const addToast = useToastStore((s) => s.addToast);
  const pendingCount = useJoinRequestStore((s) =>
    s.pendingCounts[activeServerId]
  );
  const setPendingCount = useJoinRequestStore((s) => s.setPendingCount);
  const approve = useJoinRequestStore((s) => s.approve);
  const reject = useJoinRequestStore((s) => s.reject);

  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());

  const [revision, setRevision] = useState(0);
  const [loadedCount, setLoadedCount] = useState<number>();
  const stale = loadedCount !== pendingCount;
  useEffect(() => {
    if (!stale && revision === 0 && loadedCount !== undefined) return;
    let current = true;
    listJoinRequests(activeServerId).then((res) => {
      if (!current) return;
      if (res.success && res.data) {
        setRequests(res.data.requests ?? []);
        setLoadedCount(res.data.total);
        setRevision(0);
        setPendingCount(activeServerId, res.data.total);
      } else {
        addToast("error", res.error ?? t("joinRequestsLoadError"));
      }
      setIsLoading(false);
    });
    return () => { current = false; };
  }, [activeServerId, pendingCount, stale, loadedCount, revision, addToast, setPendingCount, t]);

  function setBusy(userId: string, busy: boolean) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(userId);
      else next.delete(userId);
      return next;
    });
  }

  async function handleApprove(req: JoinRequest) {
    setBusy(req.user_id, true);
    const res = await approve(activeServerId, req.user_id);
    setBusy(req.user_id, false);
    if (res.ok) {
      setRequests((prev) => prev.filter((r) => r.user_id !== req.user_id));
      addToast("success", t("joinRequestApproved", { user: req.display_name ?? req.username }));
    } else {
      addToast("error", res.error ?? t("joinRequestActionError"));
      setRevision((n) => n + 1);
    }
  }

  async function handleReject(req: JoinRequest) {
    setBusy(req.user_id, true);
    const res = await reject(activeServerId, req.user_id);
    setBusy(req.user_id, false);
    if (res.ok) {
      setRequests((prev) => prev.filter((r) => r.user_id !== req.user_id));
    } else {
      addToast("error", res.error ?? t("joinRequestActionError"));
      setRevision((n) => n + 1);
    }
  }

  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{t("joinRequestsTitle")}</h2>
      <p className="join-request-desc">{t("joinRequestsDesc")}</p>

      {isLoading && requests.length === 0 && (
        <p className="settings-empty">{t("loading")}</p>
      )}
      {!isLoading && requests.length === 0 && (
        <p className="settings-empty">{t("joinRequestsEmpty")}</p>
      )}

      <div className="join-request-list">
        {requests.map((req) => (
          <div key={req.user_id} className="join-request-row">
            <div className="join-request-user">
              <UserAvatarButton user={identityToUser(req)} label={req.display_name ?? req.username}>
                <div className="join-request-avatar">
                  {req.avatar_url ? (
                    <img src={resolveAssetUrl(req.avatar_url)} alt="" />
                  ) : (
                    (req.display_name ?? req.username).charAt(0).toUpperCase()
                  )}
                </div>
              </UserAvatarButton>
              <div className="join-request-meta">
                <span className="join-request-name">{req.display_name ?? req.username}</span>
                <span className="join-request-sub">
                  @{req.username} · {new Date(req.created_at).toLocaleDateString()}
                </span>
              </div>
            </div>
            <div className="join-request-actions">
              <button
                className="settings-btn settings-btn-primary"
                disabled={busyIds.has(req.user_id)}
                onClick={() => handleApprove(req)}
              >
                {t("joinRequestApprove")}
              </button>
              <button
                className="settings-btn settings-btn-secondary"
                disabled={busyIds.has(req.user_id)}
                onClick={() => handleReject(req)}
              >
                {t("joinRequestReject")}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default JoinRequestsSettings;
