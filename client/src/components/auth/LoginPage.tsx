/** LoginPage — User login page. i18n: "auth" namespace. */

import { useState, useEffect } from "react";
import AuthPage from "./AuthPage";
import AuthInput from "./AuthInput";
import { useAuthReveal } from "./useAuthReveal";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuthStore, hasSignedInBefore } from "../../stores/authStore";
import { useRememberedLogin } from "./useRememberedLogin";
import AccountRecoveryModal from "./AccountRecoveryModal";
import ConnectionsModal from "../settings/ConnectionsModal";

function LoginPage() {
  // ─── Hooks ───
  const { t } = useTranslation("auth");
  const accountDeleted = useAuthStore((s) => s.accountDeleted);
  const user = useAuthStore((s) => s.user);
  const submitButton = useAuthReveal();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [isReturning] = useState(hasSignedInBefore);
  const {
    usernameInput, passwordInput, showPassword, setShowPassword, choosing, isLoading,
    canRemember, readFailed, error, remember, changeRemember, passwordServer,
    pickAccount, persistLogin, handleSubmit, handleInputChange,
  } = useRememberedLogin(isReturning, () => navigate(searchParams.get("returnUrl") ?? "/channels"));
  const [showConnections, setShowConnections] = useState(false);

  // Navigate after successful login OR account restore — both populate `user`.
  useEffect(() => {
    if (user) {
      const returnUrl = searchParams.get("returnUrl");
      navigate(returnUrl ?? "/channels");
    }
  }, [user, navigate, searchParams]);

  // ─── Render ───
  return (
    <>
      {accountDeleted && <AccountRecoveryModal onRestored={persistLogin} />}
      <ConnectionsModal isOpen={showConnections} onClose={() => setShowConnections(false)} />
      <AuthPage
        title={isReturning ? undefined : t("welcomeNew")}
        serverDisabled={isLoading || choosing}
        onChangeServer={() => { handleInputChange(); setShowConnections(true); }}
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
                  onChange={(e) => changeRemember(e.target.checked)}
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
