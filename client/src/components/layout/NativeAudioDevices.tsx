import { useTranslation } from "react-i18next";
import { useNativeAudioRouteStore } from "../../stores/nativeAudioRouteStore";
import type { SubmenuSide } from "./AudioDeviceOptions";

type Props = {
  /** The phone sheet already has its own page title. */
  hideTitle?: boolean;
  popup?: { open: boolean; toggle: (open: boolean) => void; side: SubmenuSide };
};

export default function NativeAudioDevices({ hideTitle, popup }: Props) {
  const { t } = useTranslation("settings");
  const { route, error, select, refresh } = useNativeAudioRouteStore();
  const active = route?.status === "active";
  const actual = route?.devices.find((device) => device.id === route.currentId);
  const fallback = active && route.preferred.kind !== "automatic" && !route.preferred.id;
  const current = actual
    ? t("audioRoute.current", { device: actual.name || t(`audioRoute.${actual.kind}`) })
    : t("audioRoute.waiting");
  const title = (
    <span className="adp-device-header-text">
      {!hideTitle && <span className="adp-device-header-title">{t("audioRoute.title")}</span>}
      {error !== "read" && (
        <span className="adp-device-header-active" aria-live="polite">
          {!route ? t("loading") : route.status === "idle"
            ? t("audioRoute.saved", { device: t(`audioRoute.${route.preferred.kind}`) })
            : current}
        </span>
      )}
    </span>
  );

  return (
    <>
      {popup && active && error !== "read" ? (
        <button type="button" className="adp-device-header" aria-expanded={popup.open}
          onClick={() => popup.toggle(!popup.open)}>
          {title}
          <svg className="adp-device-header-chevron" width="16" height="16" viewBox="0 0 24 24"
            fill="currentColor" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        </button>
      ) : (
        <div className="adp-section">{title}</div>
      )}
      {error === "read" ? (
        <button type="button" className="adp-submenu-item" onClick={() => void refresh()}>
          {t("audioRoute.retry")}
        </button>
      ) : (
        <>
          {route?.status === "idle" && <div className="adp-section adp-note">{t("audioRoute.idle")}</div>}
          {fallback && <div className="adp-section adp-note">{t("audioRoute.fallback")}</div>}
          {route?.pendingId && <div className="adp-section adp-note" role="status">{t("audioRoute.pending")}</div>}
          {error === "select" && <div className="adp-section adp-note" role="alert">{t("audioRoute.failed")}</div>}
          {active && (!popup || popup.open) && (
            <div className={`adp-submenu adp-routes ${popup?.side ?? "inline"}`}
              role="group" aria-label={t("audioRoute.title")}>
              {route.devices.map((device) => {
                const selected = route.preferred.id === device.id;
                return (
                  <button type="button" key={device.id} disabled={!device.selectable}
                    className={`adp-submenu-item${selected ? " selected" : ""}`}
                    aria-pressed={selected} onClick={() => select(device.id, route.generation)}>
                    <span className="adp-submenu-label">{device.name || t(`audioRoute.${device.kind}`)}</span>
                    {selected && <span className="adp-submenu-check" />}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </>
  );
}
