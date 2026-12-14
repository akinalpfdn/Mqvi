/** ConnectionBanner — WebSocket connection status indicator (connecting/disconnected). */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { WS_MAX_RECONNECT_ATTEMPTS } from "../../utils/constants";

/**
 * Grace period before the banner appears (ms). A cold start, a radio blip, or the
 * reconnect that follows unlocking the phone all finish inside this window — telling
 * the user about a five-second reconnect is noise, not information.
 */
const BANNER_GRACE = 7_000;

type ConnectionBannerProps = {
  status: "connected" | "connecting" | "disconnected";
  /** Current reconnect attempt (0 = initial connect or connected) */
  reconnectAttempt: number;
};

function ConnectionBanner(props: ConnectionBannerProps) {
  return props.status === "connected" ? null : <OfflineBanner {...props} />;
}

function OfflineBanner({ status, reconnectAttempt }: ConnectionBannerProps) {
  const { t } = useTranslation("common");
  const [isVisible, setIsVisible] = useState(false);

  // Only reconnecting successfully resets the grace timer.
  useEffect(() => {
    const timer = setTimeout(() => setIsVisible(true), BANNER_GRACE);
    return () => clearTimeout(timer);
  }, []);

  if (!isVisible) return null;

  function handleRefresh() {
    window.location.reload();
  }

  /** Banner text with retry count or disconnected message */
  function getBannerText(): string {
    if (status === "disconnected") {
      return t("connectionFailed");
    }
    // connecting — initial attempt (0) or retry
    if (reconnectAttempt > 0) {
      return t("connectionRetrying", { attempt: reconnectAttempt, max: WS_MAX_RECONNECT_ATTEMPTS });
    }
    return t("connectionConnecting");
  }

  return (
    <div className={`connection-banner ${status}`}>
      <span className="connection-banner-text">
        {getBannerText()}
      </span>
      <button className="connection-banner-btn" onClick={handleRefresh}>
        {t("connectionRefresh")}
      </button>
    </div>
  );
}

export default ConnectionBanner;
