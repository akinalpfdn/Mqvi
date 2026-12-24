/** EncryptionSettings — the keys of a device that still holds some. */

import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useE2EEStore } from "../../stores/e2eeStore";
import { useToastStore } from "../../stores/toastStore";
import * as keyStorage from "../../crypto/keyStorage";

function EncryptionSettings() {
  const hasKeys = useE2EEStore((s) => s.initStatus === "ready");
  return hasKeys ? <DeviceKeySettings /> : null;
}

function DeviceKeySettings() {
  const { t } = useTranslation("e2ee");
  const addToast = useToastStore((s) => s.addToast);

  // E2EE store state
  const localDeviceId = useE2EEStore((s) => s.localDeviceId);
  const devices = useE2EEStore((s) => s.devices);
  const fetchDevices = useE2EEStore((s) => s.fetchDevices);
  const removeDevice = useE2EEStore((s) => s.removeDevice);

  // Key fingerprint
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  useEffect(() => {
    void fetchDevices();
  }, [fetchDevices]);

  // Compute fingerprint from identity public key (SHA-256)
  useEffect(() => {
    async function loadFingerprint() {
      try {
        const identity = await keyStorage.getIdentityKeyPair();
        if (!identity) return;

        // SHA-256 hash -> hex -> 4-char groups
        const hashBuffer = await crypto.subtle.digest("SHA-256", identity.publicKey as BufferSource);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
        // First 32 chars (16 bytes), grouped by 4
        const formatted = hex
          .slice(0, 32)
          .match(/.{1,4}/g)
          ?.join(" ") ?? hex.slice(0, 32);
        setFingerprint(formatted);
      } catch { /* Device fingerprint is unavailable without a readable local identity. */ }
    }

    void loadFingerprint();
  }, []);

  /** Remove device */
  async function handleRemoveDevice(deviceId: string) {
    try {
      await removeDevice(deviceId);
      addToast("success", t("removeDeviceSuccess"));
    } catch {
      addToast("error", t("removeDeviceError"));
    }
  }

  /** Copy fingerprint to clipboard */
  function handleCopyFingerprint() {
    if (!fingerprint) return;
    navigator.clipboard.writeText(fingerprint).then(
      () => addToast("success", t("fingerprintCopied")),
      () => addToast("error", t("fingerprintCopyFailed")),
    );
  }

  /** Format date for display */
  function formatDate(dateStr: string): string {
    const date = new Date(dateStr);
    return date.toLocaleDateString([], {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{t("title")}</h2>
      <p className="settings-hint">{t("description")}</p>

      {/* ═══ Key Fingerprint ═══ */}
      {fingerprint && (
        <>
          <div className="settings-divider" />
          <h3 className="settings-section-subtitle">{t("keyFingerprint")}</h3>
          <p className="settings-hint">{t("keyFingerprintDescription")}</p>

          <div className="e2ee-fingerprint-wrap">
            <code className="e2ee-fingerprint" onClick={handleCopyFingerprint} title={t("fingerprintCopied")}>
              {fingerprint}
            </code>
          </div>
        </>
      )}

      {/* ═══ Device Management ═══ */}
      <div className="settings-divider" />
      <h3 className="settings-section-subtitle">{t("devicesTitle")}</h3>
      <p className="settings-hint">{t("devicesDescription")}</p>

      <div className="e2ee-device-list">
        {devices.length === 0 ? (
          <p className="settings-hint">{t("noDevices")}</p>
        ) : (
          devices.map((device) => {
            const isThisDevice = device.device_id === localDeviceId;

            return (
              <div key={device.id} className="e2ee-device-item">
                <div className="e2ee-device-info">
                  <span className="e2ee-device-name">
                    {device.display_name ?? device.device_id.slice(0, 8)}
                    {isThisDevice && (
                      <span className="e2ee-device-this"> ({t("thisDevice")})</span>
                    )}
                  </span>
                  <span className="e2ee-device-meta">
                    {t("lastSeen", { time: formatDate(device.last_seen_at) })}
                  </span>
                </div>

                {!isThisDevice && (
                  <button
                    onClick={() => handleRemoveDevice(device.device_id)}
                    className="settings-btn settings-btn-danger e2ee-device-remove"
                  >
                    {t("removeDevice")}
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default EncryptionSettings;
