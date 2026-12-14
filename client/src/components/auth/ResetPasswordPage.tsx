/**
 * ResetPasswordPage — Set new password via email reset link.
 * States: form | success | invalid/expired token.
 * i18n: "auth" namespace.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import * as authApi from "../../api/auth";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_BYTES, passwordByteLength } from "../../utils/constants";
import { reconcileRememberedPassword } from "../../utils/rememberedLogin";
import { useToastStore } from "../../stores/toastStore";
import { passwordErrorMessage } from "../../utils/passwordError";

function ResetPasswordPage() {
  // ─── Hooks ───
  const { t } = useTranslation("auth");
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);

  // ─── Handlers ───
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (newPassword !== confirmPassword) {
      setError(t("passwordsDoNotMatch"));
      return;
    }

    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setError(t("passwordTooShort"));
      return;
    }

    if (passwordByteLength(newPassword) > PASSWORD_MAX_BYTES) {
      setError(t("passwordTooLong"));
      return;
    }

    setIsLoading(true);
    const res = await authApi.resetPassword(token, newPassword);
    setIsLoading(false);

    if (!res.success || res.error) {
      setError(passwordErrorMessage(res, "auth:resetFailed"));
      return;
    }

    void reconcileRememberedPassword(res.data?.username).catch(() => {
      useToastStore.getState().addToast("error", t("rememberClearFailed"));
    });
    setNewPassword("");
    setConfirmPassword("");
    setIsSuccess(true);
  }

  // ─── Render: No Token ───
  if (!token) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 className="auth-title">{t("resetPasswordTitle")}</h1>
          <div className="auth-error">{t("invalidOrExpiredToken")}</div>
          <p className="auth-link">
            <Link to="/login">{t("goToLogin")}</Link>
          </p>
        </div>
      </div>
    );
  }

  // ─── Render: Success ───
  if (isSuccess) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 className="auth-title">{t("resetSuccess")}</h1>
          <p className="auth-subtitle">{t("resetSuccessSubtitle")}</p>
          <Link to="/login" className="auth-btn" style={{ display: "block", textAlign: "center", textDecoration: "none", lineHeight: "44px" }}>
            {t("goToLogin")}
          </Link>
        </div>
      </div>
    );
  }

  // ─── Render: Form ───
  return (
    <div className="auth-page">
      <div className="auth-card">
        <h1 className="auth-title">{t("resetPasswordTitle")}</h1>
        <p className="auth-subtitle">{t("resetPasswordSubtitle")}</p>

        {error && <div className="auth-error">{error}</div>}

        <form method="post" autoComplete="on" onSubmit={handleSubmit}>
          <div className="auth-field">
            <label htmlFor="new-password" className="auth-label">
              {t("newPassword")}
            </label>
            <input
              id="new-password"
              name="new-password"
              autoComplete="new-password"
              type="password"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (error) setError("");
              }}
              required
              autoFocus
              className="auth-input"
            />
          </div>

          <div className="auth-field">
            <label htmlFor="confirm-password" className="auth-label">
              {t("confirmNewPassword")}
            </label>
            <input
              id="confirm-password"
              name="confirm-password"
              autoComplete="new-password"
              type="password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (error) setError("");
              }}
              required
              className="auth-input"
            />
          </div>

          <button type="submit" disabled={isLoading} className="auth-btn">
            {isLoading ? t("resetting") : t("resetPassword")}
          </button>
        </form>

        <p className="auth-link">
          <Link to="/login">{t("backToLogin")}</Link>
        </p>
      </div>
    </div>
  );
}

export default ResetPasswordPage;
