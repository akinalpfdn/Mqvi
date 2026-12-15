/**
 * ResetPasswordPage — Set new password via email reset link.
 * States: form | success | invalid/expired token.
 * i18n: "auth" namespace.
 */

import { useState } from "react";
import AuthPage from "./AuthPage";
import AuthInput from "./AuthInput";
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
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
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
      useToastStore.getState().addToast("error", t("resetRememberClearFailed"));
    });
    setNewPassword("");
    setConfirmPassword("");
    setIsSuccess(true);
  }

  // ─── Render: No Token ───
  if (!token) {
    return (
      <AuthPage title={t("resetPasswordTitle")}>
        <div role="alert" className="auth-error">{t("invalidOrExpiredToken")}</div>
        <p className="auth-link">
          <Link to="/login">{t("goToLogin")}</Link>
        </p>
      </AuthPage>
    );
  }

  // ─── Render: Success ───
  if (isSuccess) {
    return (
      <AuthPage title={t("resetSuccess")} subtitle={t("resetSuccessSubtitle")}>
        <Link to="/login" className="auth-btn">
          {t("goToLogin")}
        </Link>
      </AuthPage>
    );
  }

  // ─── Render: Form ───
  return (
    <AuthPage title={t("resetPasswordTitle")} subtitle={t("resetPasswordSubtitle")}>
      {error && <div role="alert" className="auth-error">{error}</div>}

      <form method="post" autoComplete="on" onSubmit={handleSubmit}>
        <div className="auth-field">
          <label htmlFor="new-password" className="auth-label">
            {t("newPassword")}
          </label>
          <AuthInput
            icon="lock"
            onTogglePassword={() => setShowPassword(!showPassword)}
            id="new-password"
            name="new-password"
            autoComplete="new-password"
            type={showPassword ? "text" : "password"}
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
              if (error) setError("");
            }}
            required
            autoFocus
          />
        </div>

        <div className="auth-field">
          <label htmlFor="confirm-password" className="auth-label">
            {t("confirmNewPassword")}
          </label>
          <AuthInput
            icon="lock"
            onTogglePassword={() => setShowConfirmPassword(!showConfirmPassword)}
            id="confirm-password"
            name="confirm-password"
            autoComplete="new-password"
            type={showConfirmPassword ? "text" : "password"}
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (error) setError("");
            }}
            required
          />
        </div>

        <button type="submit" disabled={isLoading} className="auth-btn">
          {isLoading ? t("resetting") : t("resetPassword")}
        </button>
      </form>

      <p className="auth-link">
        <Link to="/login">{t("backToLogin")}</Link>
      </p>
    </AuthPage>
  );
}

export default ResetPasswordPage;
