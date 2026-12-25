/**
 * AddServerModal — Create or join a server.
 * Views: choice | create (multi-step wizard) | join (invite code).
 */

import { useBackHandler } from "../../hooks/useBackHandler";
import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useServerStore } from "../../stores/serverStore";
import { useToastStore } from "../../stores/toastStore";
import type { CreateServerRequest } from "../../types";

type AddServerModalProps = {
  onClose: () => void;
  onEntered?: (id: string) => void;
};

type View = "choice" | "create" | "join";
type HostType = "mqvi_hosted" | "self_hosted";

function AddServerModal({ onClose, onEntered }: AddServerModalProps) {
  const { t } = useTranslation("servers");
  const { t: tCommon } = useTranslation("common");
  const createServer = useServerStore((s) => s.createServer);
  const joinServer = useServerStore((s) => s.joinServer);
  const addToast = useToastStore((s) => s.addToast);

  // ─── State ───
  const [view, setView] = useState<View>("choice");

  // Create wizard state
  const [createStep, setCreateStep] = useState(1);
  const [serverName, setServerName] = useState("");
  const [hostType, setHostType] = useState<HostType>("mqvi_hosted");
  const [livekitUrl, setLivekitUrl] = useState("");
  const [livekitKey, setLivekitKey] = useState("");
  const [livekitSecret, setLivekitSecret] = useState("");
  const [isCreating, setIsCreating] = useState(false);

  // Join state
  const [inviteCode, setInviteCode] = useState("");
  const [isJoining, setIsJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const modalRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const inviteInputRef = useRef<HTMLInputElement>(null);

  // Auto-focus input on view change
  useEffect(() => {
    if (view === "create" && createStep === 1) {
      nameInputRef.current?.focus();
    } else if (view === "join") {
      inviteInputRef.current?.focus();
    }
  }, [view, createStep]);

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }

  // Close on Escape
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // ─── Create Handlers ───

  /** Total steps: 3 for self-hosted, 2 otherwise */
  const totalCreateSteps = hostType === "self_hosted" ? 3 : 2;

  function handleCreateNext() {
    if (createStep === 1 && !serverName.trim()) return;
    if (createStep < totalCreateSteps) {
      setCreateStep(createStep + 1);
    } else {
      handleCreateSubmit();
    }
  }

  function handleCreateBack() {
    if (createStep > 1) {
      setCreateStep(createStep - 1);
    } else {
      setView("choice");
    }
  }

  useBackHandler(() => {
    if (view === "create") handleCreateBack();
    else if (view === "join") setView("choice");
    else onClose();
  });

  async function handleCreateSubmit() {
    if (isCreating) return;
    setIsCreating(true);

    const req: CreateServerRequest = {
      name: serverName.trim(),
      host_type: hostType,
    };

    if (hostType === "self_hosted") {
      req.livekit_url = livekitUrl.trim();
      req.livekit_key = livekitKey.trim();
      req.livekit_secret = livekitSecret.trim();
    }

    const form = modalRef.current;
    const result = await createServer(req, !onEntered);
    setIsCreating(false);
    if (!form?.isConnected) return;

    if (result.server) {
      addToast("success", t("serverCreated"));
      onEntered?.(result.server.id);
      onClose();
    } else {
      // Backend returns the stable code "max_servers_reached" when the
      // mqvi-hosted cap is hit (kept in sync with services.MaxMqviHostedServersPerUser=3).
      const errMsg = result.error ?? "";
      if (errMsg.includes("max_servers_reached")) {
        addToast("error", t("serverCapReached", { max: 3 }));
      } else if (result.error) {
        addToast("error", result.error);
      } else {
        addToast("error", tCommon("somethingWentWrong"));
      }
    }
  }

  // ─── Join Handlers ───

  async function handleJoinSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (isJoining || !inviteCode.trim()) return;

    setIsJoining(true);
    setJoinError(null);

    const form = modalRef.current;
    const outcome = await joinServer(inviteCode.trim(), !onEntered);
    setIsJoining(false);
    if (!form?.isConnected) return;

    if (outcome.status === "joined") {
      addToast("success", t("serverJoined"));
      onEntered?.(outcome.server.id);
      onClose();
    } else if (outcome.status === "pending") {
      // Approval-required server — request queued, admin must approve.
      addToast("info", t("joinRequestSent"));
      onClose();
    } else {
      setJoinError(t("invalidInviteCode"));
    }
  }

  // ─── Create wizard validation ───

  function isCreateStepValid(): boolean {
    if (createStep === 1) return serverName.trim().length > 0;
    if (createStep === 2) return true; // host type always has a selection
    if (createStep === 3) {
      return (
        livekitUrl.trim().length > 0 &&
        livekitKey.trim().length > 0 &&
        livekitSecret.trim().length > 0
      );
    }
    return false;
  }

  /** Step indicator class based on current progress */
  function stepClass(step: number): string {
    if (step < createStep) return "add-server-step done";
    if (step === createStep) return "add-server-step active";
    return "add-server-step";
  }

  // ─── Render ───

  const title = t(view === "choice" ? "addServer" : view === "create" ? "createServer" : "joinServer");
  return createPortal(
    <div className={onEntered ? "add-server-overlay phone-add-server" : "add-server-overlay"}
      data-view={view} onClick={handleOverlayClick}>
      <div ref={modalRef} key={onEntered ? view : undefined} className="add-server-modal" role="dialog" aria-modal="true" aria-label={title}>
        {/* Header */}
        <div className="add-server-header">
          <h2 className="add-server-title">{title}</h2>
          <button className="add-server-close" aria-label={tCommon("close")} onClick={onClose}>
            &#x2715;
          </button>
        </div>

        <div className="add-server-body">
          {/* ═══ Choice View ═══ */}
          {view === "choice" && (
            <div className="add-server-choice">
              {/* Create Server */}
              <button
                className="add-server-choice-btn"
                onClick={() => setView("create")}
              >
                <div className="add-server-choice-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <line x1="12" y1="8" x2="12" y2="16" />
                    <line x1="8" y1="12" x2="16" y2="12" />
                  </svg>
                </div>
                <div className="add-server-choice-text">
                  <div className="add-server-choice-title">{t("createServer")}</div>
                  <div className="add-server-choice-desc">{t("addServerDesc")}</div>
                </div>
                <span className="add-server-choice-arrow">&#x276F;</span>
              </button>

              {/* Or separator */}
              <div className="add-server-or">{t("orSeparator")}</div>

              {/* Join Server */}
              <button
                className="add-server-choice-btn"
                onClick={() => setView("join")}
              >
                <div className="add-server-choice-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                    <polyline points="10 17 15 12 10 7" />
                    <line x1="15" y1="12" x2="3" y2="12" />
                  </svg>
                </div>
                <div className="add-server-choice-text">
                  <div className="add-server-choice-title">{t("joinServer")}</div>
                  <div className="add-server-choice-desc">{t("inviteCodePlaceholder")}</div>
                </div>
                <span className="add-server-choice-arrow">&#x276F;</span>
              </button>
            </div>
          )}

          {/* ═══ Create Wizard ═══ */}
          {view === "create" && (
            <>
              {/* Step indicator */}
              <div className="add-server-steps">
                {Array.from({ length: totalCreateSteps }, (_, i) => (
                  <div key={i} className={stepClass(i + 1)} />
                ))}
              </div>

              {/* Step 1: Server name */}
              {createStep === 1 && (
                <div className="add-server-field">
                  <label className="add-server-label">{t("serverName")}</label>
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={serverName}
                    onChange={(e) => setServerName(e.target.value)}
                    placeholder={t("serverNamePlaceholder")}
                    maxLength={100}
                    className="add-server-input"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleCreateNext();
                    }}
                  />
                </div>
              )}

              {/* Step 2: Host type */}
              {createStep === 2 && (
                <div className="host-type-cards">
                  <div
                    className={`host-type-card${hostType === "mqvi_hosted" ? " selected" : ""}`}
                    onClick={() => setHostType("mqvi_hosted")}
                  >
                    <div className="host-type-radio">
                      <div className="host-type-radio-dot" />
                    </div>
                    <div className="host-type-info">
                      <div className="host-type-name">{t("mqviHosted")}</div>
                      <div className="host-type-desc">{t("mqviHostedDesc")}</div>
                    </div>
                  </div>

                  <div
                    className={`host-type-card${hostType === "self_hosted" ? " selected" : ""}`}
                    onClick={() => setHostType("self_hosted")}
                  >
                    <div className="host-type-radio">
                      <div className="host-type-radio-dot" />
                    </div>
                    <div className="host-type-info">
                      <div className="host-type-name">{t("selfHosted")}</div>
                      <div className="host-type-desc">{t("selfHostedDesc")}</div>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 3: LiveKit config (self-hosted only) */}
              {createStep === 3 && hostType === "self_hosted" && (
                <>
                  <div className="add-server-field">
                    <label className="add-server-label" lang="en">{t("livekitUrl")}</label>
                    <input
                      type="text"
                      value={livekitUrl}
                      onChange={(e) => setLivekitUrl(e.target.value)}
                      placeholder={t("livekitUrlPlaceholder")}
                      className="add-server-input"
                      autoComplete="off"
                    />
                  </div>
                  <div className="add-server-field">
                    <label className="add-server-label">{t("livekitKey")}</label>
                    <input
                      type="text"
                      value={livekitKey}
                      onChange={(e) => setLivekitKey(e.target.value)}
                      placeholder={t("livekitKeyPlaceholder")}
                      className="add-server-input"
                      autoComplete="off"
                    />
                  </div>
                  <div className="add-server-field">
                    <label className="add-server-label">{t("livekitSecret")}</label>
                    <input
                      type="text"
                      value={livekitSecret}
                      onChange={(e) => setLivekitSecret(e.target.value)}
                      placeholder={t("livekitSecretPlaceholder")}
                      className="add-server-input"
                      autoComplete="off"
                    />
                  </div>
                </>
              )}

              <div className="add-server-actions">
                <button
                  className="add-server-btn-secondary"
                  onClick={handleCreateBack}
                >
                  {tCommon("back")}
                </button>
                <button
                  className="add-server-btn-primary"
                  onClick={handleCreateNext}
                  disabled={!isCreateStepValid() || isCreating}
                >
                  {createStep === totalCreateSteps
                    ? isCreating
                      ? t("creating")
                      : t("createButton")
                    : tCommon("next")}
                </button>
              </div>
            </>
          )}

          {/* ═══ Join View ═══ */}
          {view === "join" && (
            <form onSubmit={handleJoinSubmit}>
              <div className="add-server-field">
                <label className="add-server-label">{t("inviteCode")}</label>
                <input
                  ref={inviteInputRef}
                  type="text"
                  value={inviteCode}
                  onChange={(e) => {
                    setInviteCode(e.target.value);
                    if (joinError) setJoinError(null);
                  }}
                  placeholder={t("inviteCodePlaceholder")}
                  maxLength={32}
                  className="add-server-input"
                />
                {joinError && (
                  <p className="add-server-error" role="alert">
                    {joinError}
                  </p>
                )}
              </div>

              <div className="add-server-actions">
                <button
                  type="button"
                  className="add-server-btn-secondary"
                  onClick={() => {
                    setView("choice");
                    setJoinError(null);
                  }}
                >
                  {tCommon("back")}
                </button>
                <button
                  type="submit"
                  className="add-server-btn-primary"
                  disabled={!inviteCode.trim() || isJoining}
                >
                  {isJoining ? t("joining") : t("joinButton")}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

export default AddServerModal;
