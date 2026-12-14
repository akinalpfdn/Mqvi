/** LoginPage — User login page. i18n: "auth" namespace. */

import { useState, useEffect, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuthStore, hasSignedInBefore } from "../../stores/authStore";
import { isCapacitor, isNativeApp, SERVER_URL } from "../../utils/constants";
import { detectOS, shouldShowDownloadPrompt } from "../../utils/detectOS";
import {
  type RememberIntent, androidPasswordServer, canRememberLogin, choosePassword, finishLogin,
  loadRememberedLogin, loginServer, finishAndroidLogin, usernameForLogin,
} from "../../utils/rememberedLogin";
import { useToastStore } from "../../stores/toastStore";
import AccountRecoveryModal from "./AccountRecoveryModal";
import ConnectionsModal from "../settings/ConnectionsModal";

function LoginPage() {
  // ─── Hooks ───
  const { t } = useTranslation("auth");
  const login = useAuthStore((s) => s.login);
  const isLoading = useAuthStore((s) => s.isLoading);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);
  const accountDeleted = useAuthStore((s) => s.accountDeleted);
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [isReturning] = useState(hasSignedInBefore);
  const usernameInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const touched = useRef(false);
  const submitting = useRef(false);
  // Only a provider selection proves this password is already in the provider.
  const selectedLogin = useRef<{ username: string; password: string } | null>(null);
  const pickerOpen = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const passwordServer = androidPasswordServer();
  const canRemember = canRememberLogin();
  const server = isCapacitor() && loginServer(SERVER_URL);
  const [readFailed, setReadFailed] = useState(false);
  const [remember, setRemember] = useState<RememberIntent>("keep");
  const [showPassword, setShowPassword] = useState(false);
  const [showConnections, setShowConnections] = useState(false);

  // Navigate after successful login OR account restore — both populate `user`.
  useEffect(() => {
    if (user) {
      const returnUrl = searchParams.get("returnUrl");
      navigate(returnUrl ?? "/channels");
    }
  }, [user, navigate, searchParams]);

  // ─── Handlers ───
  const pickAccount = useCallback(async (automatic: boolean) => {
    const username = usernameInput.current;
    const password = passwordInput.current;
    if (!username || !password || pickerOpen.current || submitting.current) return;
    if (automatic && (touched.current || username.value || password.value)) return;
    touched.current = true;
    pickerOpen.current = true;
    setChoosing(true);
    try {
      const choice = await choosePassword(automatic);
      if (usernameInput.current !== username || passwordInput.current !== password) return;
      if (choice.status === "cancelled") return;
      if (choice.status !== "selected") {
        if (!automatic || choice.status === "wrongServer") {
          useToastStore.getState().addToast("info", t(choice.status === "empty" ? "noSavedAccounts" : "differentServer"));
        }
        return;
      }
      if (automatic && (username.value || password.value)) return;
      setShowPassword(false);
      username.value = choice.username;
      password.value = choice.password;
      selectedLogin.current = { username: choice.username, password: choice.password };
      clearError();
    } catch {
      if (!automatic && usernameInput.current === username) {
        useToastStore.getState().addToast("error", t("passwordManagerUnavailable"));
      }
    } finally {
      pickerOpen.current = false;
      setChoosing(false);
    }
  }, [clearError, t]);

  useEffect(() => {
    if (!canRemember || touched.current) return;
    let cancelled = false;
    async function fillLogin() {
      const saved = await loadRememberedLogin().catch(() => {
        if (!cancelled) setReadFailed(true);
        return null;
      });
      const username = usernameInput.current;
      const password = passwordInput.current;
      // Some autofill providers update the DOM without dispatching an input event.
      if (cancelled || touched.current || !username || !password || username.value || password.value) return;
      if (saved) {
        username.value = saved.username;
        password.value = saved.password;
        setRemember("save");
      } else if (passwordServer && isReturning) {
        await pickAccount(true);
      }
    }
    void fillLogin();
    return () => { cancelled = true; };
  }, [canRemember, passwordServer, isReturning, pickAccount]);

  function persistLogin(username: string, password: string, keyboardAccount = false) {
    if (passwordServer) {
      const original = selectedLogin.current;
      const same = original?.username.toLowerCase() === username.toLowerCase() && original.password === password;
      selectedLogin.current = null;
      const source = keyboardAccount || same ? "provider" : "manual";
      void finishAndroidLogin({ username, password }, source).catch(() => {
        useToastStore.getState().addToast("error", t("passwordManagerSaveFailed"));
      });
    }
    // The route may already have changed. Storage failures cannot undo sign-in.
    void finishLogin({ username, password }, remember).catch(() => {
      useToastStore.getState().addToast("error", t(remember === "save" ? "rememberSaveFailed" : "rememberClearFailed"));
    });
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isLoading || choosing || submitting.current) return;
    const username = usernameInput.current?.value.trim();
    const password = passwordInput.current?.value;
    if (!username || !password) return;
    const loginName = usernameForLogin(username);
    if (!loginName) {
      useToastStore.getState().addToast("error", t("differentServer"));
      return;
    }
    touched.current = true;
    submitting.current = true;
    try {
      if (!await login(loginName, password)) return;
      persistLogin(loginName, password, loginName !== username);
      navigate(searchParams.get("returnUrl") ?? "/channels");
    } finally {
      submitting.current = false;
    }
  }

  function handleInputChange() {
    touched.current = true;
    if (error) clearError();
  }

  // ─── Render ───
  return (
    <div className="auth-page">
      {accountDeleted && <AccountRecoveryModal onRestored={persistLogin} />}
      <ConnectionsModal isOpen={showConnections} onClose={() => setShowConnections(false)} />
      <div className="auth-card">
        {/* Header */}
        <h1 className="auth-title">{t(isReturning ? "welcomeBack" : "welcomeNew")}</h1>
        <p className="auth-subtitle">{t(isReturning ? "excitedToSeeYou" : "welcomeNewSubtitle")}</p>

        {server && <p className="auth-login-server">{new URL(server).host}</p>}
        {readFailed && <div role="status" className="auth-error">{t("rememberReadFailed")}</div>}

        {/* Error Banner */}
        {error && <div className="auth-error">{error}</div>}

        {/* Form */}
        <form method="post" autoComplete="on" onSubmit={handleSubmit}>
          <div className="auth-field">
            <label htmlFor="username" className="auth-label">
              {t("username")}
            </label>
            <input
              id="username"
              type="text"
              name="username"
              ref={usernameInput}
              readOnly={choosing || isLoading}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              onChange={handleInputChange}
              required
              autoFocus
              className="auth-input"
            />
          </div>

          <div className="auth-field">
            <label htmlFor="password" className="auth-label">
              {t("password")}
            </label>
            <div className="auth-field-password">
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                name="password"
                ref={passwordInput}
                readOnly={choosing || isLoading}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                onChange={handleInputChange}
                required
                className="auth-input"
              />
              <button
                type="button"
                className="auth-password-toggle"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={t(showPassword ? "hidePassword" : "showPassword")}
              >
                {showPassword ? (
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          {canRemember && (
            <div className="auth-login-options">
              <label className="auth-remember">
                <input
                  type="checkbox"
                  checked={remember === "save"}
                  disabled={isLoading || choosing}
                  onChange={(e) => {
                    touched.current = true;
                    setRemember(e.target.checked ? "save" : "forget");
                  }}
                />
                <span>{t("rememberMe")}</span>
              </label>
              {passwordServer && (
                <button type="button" className="auth-saved-accounts" onClick={() => pickAccount(false)}
                  disabled={choosing || isLoading} aria-busy={choosing}>
                  {t("savedAccounts")}
                </button>
              )}
            </div>
          )}

          <button type="submit" disabled={isLoading || choosing} className="auth-btn">
            {isLoading ? t("loggingIn") : t("login")}
          </button>
        </form>

        {/* Forgot Password Link */}
        <p className="auth-link" style={{ marginTop: "12px" }}>
          <Link to="/forgot-password">{t("forgotPassword")}</Link>
        </p>

        {/* Footer Link */}
        <p className="auth-link">
          {t("needAccount")}{" "}
          <Link to={searchParams.get("returnUrl") ? `/register?returnUrl=${searchParams.get("returnUrl")}` : "/register"}>{t("registerLink")}</Link>
        </p>

        {/* Desktop download hint — only on web browsers with desktop OS */}
        {shouldShowDownloadPrompt() && (() => {
          const { url, i18nKey } = detectOS();
          return (
            <a href={url} className="auth-download-link" target="_blank" rel="noopener noreferrer">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              {t(i18nKey)}
            </a>
          );
        })()}

        {isNativeApp() && (
          <p className="auth-link">
            <button type="button" className="auth-terms-link" disabled={isLoading || choosing} onClick={() => { touched.current = true; setShowConnections(true); }}>
              {t("changeServer")}
            </button>
          </p>
        )}

        {!isNativeApp() && (
          <Link to="/" className="auth-home-link">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
            {t("backToHome")}
          </Link>
        )}
      </div>
    </div>
  );
}

export default LoginPage;
