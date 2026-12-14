/** LoginPage — User login page. i18n: "auth" namespace. */

import { useState, useEffect, useRef, useCallback } from "react";
import AuthPage from "./AuthPage";
import AuthInput from "./AuthInput";
import { useAuthReveal } from "./useAuthReveal";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuthStore, hasSignedInBefore } from "../../stores/authStore";
import {
  type RememberIntent, androidPasswordServer, canRememberLogin, choosePassword, finishLogin,
  loadRememberedLogin, finishAndroidLogin, usernameForLogin,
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
  const submitButton = useAuthReveal();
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
    <>
      {accountDeleted && <AccountRecoveryModal onRestored={persistLogin} />}
      <ConnectionsModal isOpen={showConnections} onClose={() => setShowConnections(false)} />
      <AuthPage
        title={isReturning ? undefined : t("welcomeNew")}
        serverDisabled={isLoading || choosing}
        onChangeServer={() => { touched.current = true; setShowConnections(true); }}
      >
        {readFailed && <div role="status" className="auth-error">{t("rememberReadFailed")}</div>}

        {error && <div role="alert" className="auth-error">{error}</div>}

        <form method="post" autoComplete="on" onSubmit={handleSubmit}>
          <div className="auth-field">
            <label htmlFor="username" className="auth-label">
              {t("username")}
            </label>
            <AuthInput
              icon="user"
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
            />
          </div>

          <div className="auth-field">
            <div className="auth-label-row">
              <label htmlFor="password" className="auth-label">{t("password")}</label>
              <Link to="/forgot-password">{t("forgotPassword")}</Link>
            </div>
            <AuthInput
              icon="lock"
              onTogglePassword={() => setShowPassword(!showPassword)}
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
            />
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

          <button ref={submitButton} type="submit" disabled={isLoading || choosing} className="auth-btn">
            {isLoading ? t("loggingIn") : t("login")}
          </button>
        </form>

        <p className="auth-link">
          {t("needAccount")}{" "}
          <Link to={searchParams.get("returnUrl") ? `/register?returnUrl=${searchParams.get("returnUrl")}` : "/register"}>{t("registerLink")}</Link>
        </p>
      </AuthPage>
    </>
  );
}

export default LoginPage;
