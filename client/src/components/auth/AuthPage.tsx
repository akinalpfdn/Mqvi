import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { isNativeApp, publicAsset, SERVER_URL } from "../../utils/constants";
import { detectOS, shouldShowDownloadPrompt } from "../../utils/detectOS";
import { loginServer } from "../../utils/rememberedLogin";
import "./AuthPage.css";

type AuthPageProps = {
  title?: string;
  subtitle?: string;
  children: ReactNode;
  compact?: boolean;
  onChangeServer?: () => void;
  serverDisabled?: boolean;
};

function WebLinks() {
  const { t } = useTranslation("auth");
  const { url, i18nKey } = detectOS();
  return (
    <footer className="auth-web-links">
      <Link to="/">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        {t("backToHome")}
      </Link>
      {shouldShowDownloadPrompt() && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
          </svg>
          {t(i18nKey)}
        </a>
      )}
    </footer>
  );
}

export default function AuthPage({ title, subtitle, children, compact, onChangeServer, serverDisabled }: AuthPageProps) {
  const { t } = useTranslation("auth");
  const native = isNativeApp();
  const server = native && onChangeServer && loginServer(SERVER_URL);
  const host = server ? new URL(server).host : null;

  return (
    <main className="auth-page" aria-label={title ?? t("login")} data-compact={compact || undefined}>
      <div className="auth-card">
        <header className="auth-header">
          <img className="auth-logo" src={publicAsset("mqvi-icon-256.png")} alt="Mqvi" draggable={false} />
          {title && <h1 className="auth-title">{title}</h1>}
          {subtitle && <p className="auth-subtitle">{subtitle}</p>}
          {native && onChangeServer && (
            <button type="button" className="auth-server" onClick={onChangeServer} disabled={serverDisabled}
              aria-label={host ? `${t("changeServer")} · ${host}` : t("changeServer")} title={t("changeServer")}>
              <span>{host ?? t("changeServer")}</span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
            </button>
          )}
        </header>
        {children}
        {!native && onChangeServer && <WebLinks />}
      </div>
    </main>
  );
}
