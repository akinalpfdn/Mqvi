/**
 * AudioDeviceOptions — the contents of the microphone / output options: the device list, the
 * volume (and for the mic, sensitivity) slider, and the Voice settings link. Shown in a popup
 * beside the user bar on desktop (AudioDevicePopup) and as a page of the ⋯ sheet on phones.
 */

import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useVoiceStore } from "../../stores/voiceStore";
import { useSettingsStore } from "../../stores/settingsStore";
import { useAudioDeviceStore } from "../../stores/audioDeviceStore";
import { usesNativeVoice } from "../../utils/nativePlugins";

type DeviceOption = {
  deviceId: string;
  label: string;
};

/** Where the device list opens: beside the popup when the screen has room, else inside it. */
export type SubmenuSide = "right" | "left" | "inline";

type AudioDeviceOptionsProps = {
  kind: "input" | "output";
  isDeviceListOpen: boolean;
  onToggleDeviceList: (open: boolean) => void;
  listSide: SubmenuSide;
  /** Called after the settings link opened Voice settings, so the container can close. */
  onDone: () => void;
};

function AudioDeviceOptions({ kind, isDeviceListOpen, onToggleDeviceList, listSide, onDone }: AudioDeviceOptionsProps) {
  const { t } = useTranslation("settings");
  const { t: tv } = useTranslation("voice");
  const allDevices = useAudioDeviceStore((s) => s.devices);

  const inputDevice = useVoiceStore((s) => s.inputDevice);
  const outputDevice = useVoiceStore((s) => s.outputDevice);
  const masterVolume = useVoiceStore((s) => s.masterVolume);
  const inputVolume = useVoiceStore((s) => s.inputVolume);
  const micSensitivity = useVoiceStore((s) => s.micSensitivity);
  const setInputDevice = useVoiceStore((s) => s.setInputDevice);
  const setOutputDevice = useVoiceStore((s) => s.setOutputDevice);
  const setMasterVolume = useVoiceStore((s) => s.setMasterVolume);
  const setInputVolume = useVoiceStore((s) => s.setInputVolume);
  const setMicSensitivity = useVoiceStore((s) => s.setMicSensitivity);
  const openSettings = useSettingsStore((s) => s.openSettings);

  // The mobile apps' voice and calls run in native engines that do not take the page's device
  // choice; listing devices here would offer a switch that changes nothing.
  const devicesHandledNatively = usesNativeVoice();

  const selectedDevice = kind === "input" ? inputDevice : outputDevice;
  const setDevice = kind === "input" ? setInputDevice : setOutputDevice;

  // Read from the app's list; during a call, opening the picker lists nothing.
  // Not in the mobile apps: naming the mics opens one in the page, beside the native call's.
  useEffect(() => {
    if (devicesHandledNatively) return;
    void useAudioDeviceStore.getState().ensureListed(kind === "input");
  }, [kind, devicesHandledNatively]);

  const devices: DeviceOption[] = useMemo(
    () =>
      allDevices
        .filter((d) => d.kind === (kind === "input" ? "audioinput" : "audiooutput"))
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || `${kind === "input" ? t("inputDevice") : t("outputDevice")} ${i + 1}`,
        })),
    [allDevices, kind, t]
  );

  const activeDevice = devices.find((d) => d.deviceId === selectedDevice)
    ?? devices.find((d) => d.deviceId === "default" || d.deviceId === "")
    ?? devices[0];
  const activeLabel = activeDevice?.label ?? (kind === "input" ? t("inputDevice") : t("outputDevice"));

  const volumeValue = kind === "input" ? inputVolume : masterVolume;
  const volumeMax = kind === "input" ? 200 : 100;

  const handleVolumeChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = Number(e.target.value);
      if (kind === "input") {
        setInputVolume(val);
      } else {
        setMasterVolume(val);
      }
    },
    [kind, setMasterVolume, setInputVolume]
  );

  const handleSensitivityChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setMicSensitivity(Number(e.target.value));
    },
    [setMicSensitivity]
  );

  const handleDeviceSelect = useCallback(
    (deviceId: string) => {
      setDevice(deviceId);
      onToggleDeviceList(false);
    },
    [setDevice, onToggleDeviceList]
  );

  const handleOpenSettings = useCallback(() => {
    openSettings("voice");
    onDone();
  }, [openSettings, onDone]);

  return (
    <>
      {/* Device header — click to expand the device list */}
      {!devicesHandledNatively && (
      <button
        className="adp-device-header"
        onClick={() => onToggleDeviceList(!isDeviceListOpen)}
      >
        <div className="adp-device-header-text">
          <span className="adp-device-header-title">
            {kind === "input" ? t("inputDevice") : t("outputDevice")}
          </span>
          <span className="adp-device-header-active">{activeLabel}</span>
        </div>
        <svg
          className={`adp-device-header-chevron${isDeviceListOpen ? " open" : ""}`}
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </button>
      )}

      {!devicesHandledNatively && isDeviceListOpen && (
        <div className={`adp-submenu ${listSide}`}>
          {devices.map((d) => {
            const isDefault = d.deviceId === "default" || d.deviceId === "";
            const isSelected = selectedDevice
              ? selectedDevice === d.deviceId
              : isDefault;
            return (
              <button
                key={d.deviceId}
                className={`adp-submenu-item${isSelected ? " selected" : ""}`}
                onClick={() => handleDeviceSelect(d.deviceId)}
              >
                <span className="adp-submenu-label">{d.label}</span>
                {isSelected && (
                  <div className="adp-submenu-check" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {!devicesHandledNatively && <div className="adp-divider" />}

      {/* Volume slider */}
      <div className="adp-section">
        <div className="adp-label">
          {kind === "input" ? tv("micVolume") : t("masterVolume")}
        </div>
        <div className="adp-slider-row">
          <input
            type="range"
            min={0}
            max={volumeMax}
            value={volumeValue}
            onChange={handleVolumeChange}
            className="adp-range"
            style={{
              background: `linear-gradient(to right, var(--primary) ${(volumeValue / volumeMax) * 100}%, var(--bg-5) ${(volumeValue / volumeMax) * 100}%)`,
            }}
          />
          <span className="adp-vol-value">{volumeValue}%</span>
        </div>
      </div>

      {/* Mic sensitivity slider (input only) */}
      {kind === "input" && (
        <div className="adp-section">
          <div className="adp-label">{t("micSensitivity")}</div>
          <div className="adp-slider-row">
            <input
              type="range"
              min={0}
              max={100}
              value={micSensitivity}
              onChange={handleSensitivityChange}
              className="adp-range"
              style={{
                background: `linear-gradient(to right, var(--primary) ${micSensitivity}%, var(--bg-5) ${micSensitivity}%)`,
              }}
            />
            <span className="adp-vol-value">{micSensitivity}%</span>
          </div>
        </div>
      )}

      <div className="adp-divider" />

      {/* Voice Settings link */}
      <button className="adp-settings-link" onClick={handleOpenSettings}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8.3-3.7a1.5 1.5 0 0 1 .3 1.7l-.9 1.5a1.5 1.5 0 0 1-1.6.7l-1.1-.2a7 7 0 0 1-1.2.7l-.3 1.1a1.5 1.5 0 0 1-1.4 1h-1.8a1.5 1.5 0 0 1-1.4-1l-.3-1.1a7 7 0 0 1-1.2-.7l-1.1.2a1.5 1.5 0 0 1-1.6-.7l-.9-1.5a1.5 1.5 0 0 1 .3-1.7l.8-.9V10a7 7 0 0 1 0-1.4l-.8-.9a1.5 1.5 0 0 1-.3-1.7l.9-1.5a1.5 1.5 0 0 1 1.6-.7l1.1.2a7 7 0 0 1 1.2-.7l.3-1.1a1.5 1.5 0 0 1 1.4-1h1.8a1.5 1.5 0 0 1 1.4 1l.3 1.1a7 7 0 0 1 1.2.7l1.1-.2a1.5 1.5 0 0 1 1.6.7l.9 1.5a1.5 1.5 0 0 1-.3 1.7l-.8.9a7 7 0 0 1 0 1.4l.8.9z" />
        </svg>
        {t("voiceSettings")}
      </button>
    </>
  );
}

export default AudioDeviceOptions;
