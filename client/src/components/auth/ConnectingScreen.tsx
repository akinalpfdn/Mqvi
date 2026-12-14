/** ConnectingScreen — a session is stored but the server cannot be reached yet. i18n: "auth" namespace. */

import { useTranslation } from "react-i18next";
import { useAuthStore } from "../../stores/authStore";
import { restoreFromCache } from "../../cache/cacheBoot";
import { useBootRetry } from "../../hooks/useBootRetry";
import LoadingIndicator from "../shared/LoadingIndicator";

function ConnectingScreen() {
  const { t } = useTranslation("auth");
  const initialize = useAuthStore((s) => s.initialize);
  const abandonSession = useAuthStore((s) => s.abandonSession);
  useBootRetry(() => initialize(restoreFromCache));

  return (
    <div className="app-loading app-connecting">
      <LoadingIndicator decorative />
      <p className="app-connecting-text" aria-live="polite">{t("connectingMessage")}</p>
      <button type="button" className="app-connecting-logout" onClick={abandonSession}>
        {t("connectingLogout")}
      </button>
    </div>
  );
}

export default ConnectingScreen;
