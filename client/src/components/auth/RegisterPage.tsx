/** RegisterPage — User registration page. i18n: "auth" namespace. */

import { useState, useRef, useEffect } from "react";
import AuthPage from "./AuthPage";
import AuthInput from "./AuthInput";
import { useAuthReveal } from "./useAuthReveal";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuthStore } from "../../stores/authStore";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_BYTES, passwordByteLength } from "../../utils/constants";
import { finishPasswordLogin } from "../../utils/passwordManager";
import { useToastStore } from "../../stores/toastStore";
import ConnectionsModal from "../settings/ConnectionsModal";

/** Inline modal for Terms of Service / Privacy Policy */
function LegalModal({ type, onClose }: { type: "terms" | "privacy"; onClose: () => void }) {
  const { t } = useTranslation(type);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const sections: { title: string; content: string | string[] }[] = type === "terms" ? [
    { title: t("acceptanceTitle"), content: t("acceptanceDesc") },
    { title: t("serviceTitle"), content: t("serviceDesc") },
    { title: t("accountTitle"), content: t("accountDesc") },
    { title: t("contentTitle"), content: t("contentDesc") },
    { title: t("conductTitle"), content: [t("conductDesc"), t("conductItem1"), t("conductItem2"), t("conductItem3"), t("conductItem4"), t("conductItem5")] },
    { title: t("zeroToleranceTitle"), content: t("zeroToleranceDesc") },
    { title: t("moderationTitle"), content: t("moderationDesc") },
    { title: t("ipTitle"), content: t("ipDesc") },
    { title: t("disclaimerTitle"), content: t("disclaimerDesc") },
    { title: t("liabilityTitle"), content: t("liabilityDesc") },
    { title: t("indemnityTitle"), content: t("indemnityDesc") },
    { title: t("terminationTitle"), content: t("terminationDesc") },
    { title: t("copyrightTitle"), content: t("copyrightDesc") },
    { title: t("selfHostTitle"), content: t("selfHostDesc") },
    { title: t("voiceTitle"), content: t("voiceDesc") },
    { title: t("changesTitle"), content: t("changesDesc") },
    { title: t("lawTitle"), content: t("lawDesc") },
    { title: t("contactTitle"), content: t("contactDesc") },
  ] : [
    { title: t("introTitle"), content: t("introDesc") },
    { title: t("dataCollectedTitle"), content: [t("dataItem1"), t("dataItem2"), t("dataItem3"), t("dataItem4")] },
    { title: t("dataUsageTitle"), content: [t("dataUsageDesc"), t("usageItem1"), t("usageItem2"), t("usageItem3")] },
    { title: t("noTrackingTitle"), content: t("noTrackingDesc") },
    { title: t("dataSharingTitle"), content: t("dataSharingDesc") },
    { title: t("selfHostTitle"), content: t("selfHostDesc") },
    { title: t("deletionTitle"), content: t("deletionDesc") },
    { title: t("contactTitle"), content: t("contactDesc") },
  ];

  return (
    <div
      className="legal-modal-overlay"
      ref={overlayRef}
      onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}
    >
      <div className="legal-modal">
        <div className="legal-modal-header">
          <h2>{t("title")}</h2>
          <button className="legal-modal-close" onClick={onClose}>&#x2715;</button>
        </div>
        <div className="legal-modal-body">
          {sections.map((s, i) => (
            <div key={i} className="legal-modal-section">
              <h3>{s.title}</h3>
              {Array.isArray(s.content) ? (
                <>
                  <p>{s.content[0]}</p>
                  <ul>
                    {s.content.slice(1).map((item, j) => (
                      <li key={j}>{item}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>{s.content}</p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function RegisterPage() {
  // ─── Hooks ───
  const { t } = useTranslation("auth");
  const register = useAuthStore((s) => s.register);
  const isLoading = useAuthStore((s) => s.isLoading);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const submitButton = useAuthReveal();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [legalModal, setLegalModal] = useState<"terms" | "privacy" | null>(null);
  const [showConnections, setShowConnections] = useState(false);

  // ─── Handlers ───
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError(null);

    if (password !== confirmPassword) {
      setLocalError(t("passwordsDoNotMatch"));
      return;
    }

    if (password.length < PASSWORD_MIN_LENGTH) {
      setLocalError(t("passwordTooShort"));
      return;
    }

    if (passwordByteLength(password) > PASSWORD_MAX_BYTES) {
      setLocalError(t("passwordTooLong"));
      return;
    }

    const success = await register(
      username,
      password,
      displayName || undefined,
      email || undefined,
    );
    if (success) {
      void finishPasswordLogin({ username: username.trim(), password }, "manual").catch(() => {
        useToastStore.getState().addToast("error", t("passwordManagerSaveFailed"));
      });
      // Redirect to returnUrl (e.g. invite link) or /channels
      const returnUrl = searchParams.get("returnUrl");
      navigate(returnUrl ?? "/channels");
    }
  }

  function handleInputChange() {
    if (error) clearError();
    if (localError) setLocalError(null);
  }

  const displayError = localError ?? error;

  // ─── Render ───
  return (
    <>
      <ConnectionsModal isOpen={showConnections} onClose={() => setShowConnections(false)} />
      <AuthPage compact title={t("createAccount")} onChangeServer={() => setShowConnections(true)}>
        {displayError && <div role="alert" className="auth-error">{displayError}</div>}

        <form method="post" autoComplete="on" onSubmit={handleSubmit}>
          <div className="auth-field">
            <label htmlFor="username" className="auth-label">
              {t("username")} <span className="auth-required" aria-hidden="true">*</span>
            </label>
            <AuthInput
              icon="user"
              id="username"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              type="text"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                handleInputChange();
              }}
              required
              autoFocus
              minLength={3}
              maxLength={32}
              pattern="[a-zA-Z0-9_]+"
              title="Letters, numbers, and underscores only"
            />
          </div>

          <div className="auth-field">
            <label htmlFor="displayName" className="auth-label">
              {t("displayName")}
            </label>
            <AuthInput
              icon="name"
              id="displayName"
              name="displayName"
              autoComplete="nickname"
              type="text"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                handleInputChange();
              }}
              maxLength={32}
            />
          </div>

          <div className="auth-field">
            <label htmlFor="email" className="auth-label">
              {t("emailOptional")}
            </label>
            <AuthInput
              icon="email"
              id="email"
              name="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                handleInputChange();
              }}
              placeholder={t("emailPlaceholder")}
            />
            {/* Warn if no email — password reset won't work */}
            {!email.trim() && (
              <p className="auth-email-warning">{t("emailWarning")}</p>
            )}
          </div>

          <div className="auth-field">
            <label htmlFor="password" className="auth-label">
              {t("password")} <span className="auth-required" aria-hidden="true">*</span>
            </label>
            <AuthInput
              icon="lock"
              onTogglePassword={() => setShowPassword(!showPassword)}
              id="password"
              name="password"
              autoComplete="new-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                handleInputChange();
              }}
              required
              minLength={PASSWORD_MIN_LENGTH}
            />
            <span className="auth-hint">{t("passwordHint")}</span>
          </div>

          <div className="auth-field">
            <label htmlFor="confirmPassword" className="auth-label">
              {t("confirmPassword")} <span className="auth-required" aria-hidden="true">*</span>
            </label>
            <AuthInput
              icon="lock"
              onTogglePassword={() => setShowConfirmPassword(!showConfirmPassword)}
              id="confirmPassword"
              name="confirmPassword"
              autoComplete="new-password"
              type={showConfirmPassword ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                handleInputChange();
              }}
              required
            />
          </div>

          <label className="auth-terms-check">
            <input
              type="checkbox"
              checked={acceptedTerms}
              onChange={(e) => setAcceptedTerms(e.target.checked)}
            />
            <span>
              {t("agreeToTermsPre")}
              <button type="button" className="auth-terms-link" onClick={() => setLegalModal("terms")}>{t("termsLink")}</button>
              {t("agreeToTermsMid")}
              <button type="button" className="auth-terms-link" onClick={() => setLegalModal("privacy")}>{t("privacyLink")}</button>
              {t("agreeToTermsPost")}
            </span>
          </label>

          <button ref={submitButton} type="submit" disabled={isLoading || !acceptedTerms} className="auth-btn">
            {isLoading ? t("registering") : t("register")}
          </button>
        </form>

        <p className="auth-link">
          {t("alreadyHaveAccount")}{" "}
          <Link to={searchParams.get("returnUrl") ? `/login?returnUrl=${searchParams.get("returnUrl")}` : "/login"}>{t("loginLink")}</Link>
        </p>
      </AuthPage>
      {legalModal && <LegalModal type={legalModal} onClose={() => setLegalModal(null)} />}
    </>
  );
}

export default RegisterPage;
