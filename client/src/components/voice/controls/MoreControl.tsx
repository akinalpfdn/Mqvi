/**
 * MoreControl — the phone row's ⋯ button. It holds what does not fit on a phone: the microphone,
 * output and share quality options and the soundboard, each a page of the sheet with a back button
 * to the list. Pages, not popups: a popup anchored to a button at the screen's edge ran off it.
 */

import { useVoiceStore } from "../../../stores/voiceStore";
import { useCameraEffectStore } from "../../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import MobileBottomSheet from "../../shared/MobileBottomSheet";
import NativeAudioDevices from "../../layout/NativeAudioDevices";
import { usesNativeVoice } from "../../../utils/nativePlugins";
import AudioDeviceOptions from "../../layout/AudioDeviceOptions";
import ScreenShareQualityOptions from "../../layout/ScreenShareQualityOptions";
import SoundboardPanel from "../../soundboard/SoundboardPanel";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type MoreControlProps = {
  variant: VoiceControlVariant;
  nativeCall?: boolean;
  /** Given when the row has no share button of its own: the sheet starts and stops the share. */
  onToggleScreenShare?: () => void;
};

type SheetView = "menu" | "route" | "input" | "output" | "quality" | "soundboard";

function MoreControl({ variant, nativeCall = false, onToggleScreenShare }: MoreControlProps) {
  const { t } = useTranslation("voice");
  const { t: ts } = useTranslation("settings");
  const { t: tSb } = useTranslation("soundboard");
  const { t: tc } = useTranslation("common");
  const [sheet, setSheet] = useState<SheetView | null>(null);
  const [isDeviceListOpen, setIsDeviceListOpen] = useState(false);
  const camera = useRoomCameraStore((s) => s.native ? s.controls : null);
  const hasBackgrounds = useRoomCameraStore((s) => !!s.controls);
  const isSharing = useVoiceStore((s) => s.isStreaming) && !!onToggleScreenShare;
  const classes = VOICE_CONTROL_CLASSES[variant];

  const closeSheet = () => setSheet(null);
  function openPage(page: SheetView) {
    setIsDeviceListOpen(false);
    setSheet(page);
  }
  // Back steps out of a page to the list, then closes the sheet.
  const goBack = () => (sheet === "menu" ? closeSheet() : openPage("menu"));

  const pageTitle: Record<Exclude<SheetView, "menu">, string> = {
    route: ts("audioRoute.title"),
    input: t("micOptions"),
    output: t("outputOptions"),
    quality: t("screenShareOptions"),
    soundboard: tSb("soundboard"),
  };

  return (
    <>
      <button
        type="button"
        className={controlClass(classes.button, classes.on, sheet !== null || isSharing)}
        onClick={() => (sheet ? closeSheet() : openPage("menu"))}
        title={t("moreOptions")}
        aria-label={t("moreOptions")}
        aria-expanded={sheet !== null}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </button>

      <MobileBottomSheet isOpen={sheet !== null} onClose={closeSheet} onBack={goBack}>
        {sheet && sheet !== "menu" ? (
          <div className="more-sheet-page">
            <div className="more-sheet-head">
              <button type="button" className="more-sheet-back" onClick={() => openPage("menu")} aria-label={tc("back")} title={tc("back")}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <span className="more-sheet-title">{pageTitle[sheet]}</span>
            </div>
            {sheet === "route" && <NativeAudioDevices hideTitle />}
            {sheet === "soundboard" && <SoundboardPanel />}
            {(sheet === "input" || sheet === "output") && (
              <AudioDeviceOptions
                kind={sheet}
                isDeviceListOpen={isDeviceListOpen}
                onToggleDeviceList={setIsDeviceListOpen}
                listSide="inline"
                onDone={closeSheet}
              />
            )}
            {sheet === "quality" && <ScreenShareQualityOptions onPicked={() => openPage("menu")} showTitle={false} />}
          </div>
        ) : (
          <div className="mobile-bs-actions-list">
            {onToggleScreenShare && (
              <button type="button" className="mobile-bs-action"
                onClick={() => { closeSheet(); onToggleScreenShare(); }}>
                <span className="mobile-bs-action-icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M3 4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6v2H7a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2h-2v-2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H3zm9 4a1 1 0 0 1 1 1v2h2a1 1 0 1 1 0 2h-2v2a1 1 0 1 1-2 0v-2H9a1 1 0 1 1 0-2h2V9a1 1 0 0 1 1-1z" />
                  </svg>
                </span>
                {t(isSharing ? "stopScreenShare" : "screenShare")}
              </button>
            )}
            {camera?.on && (
              <button type="button" className="mobile-bs-action" disabled={camera.busy}
                onClick={() => { closeSheet(); camera.select(camera.deviceId === "front" ? "back" : "front"); }}>
                <span className="mobile-bs-action-icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                    <path d="M21 4v6h-6M3 20v-6h6M4 9a9 9 0 0 1 16-2l1 3M20 15a9 9 0 0 1-16 2l-1-3"/>
                  </svg>
                </span>
                {tc("switchCamera")}
              </button>
            )}
            {hasBackgrounds && (
              <button type="button" className="mobile-bs-action"
                onClick={() => { closeSheet(); useCameraEffectStore.getState().openPicker(); }}>
                <span className="mobile-bs-action-icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                    <circle cx="12" cy="9" r="3" /><path d="M6.5 19a5.5 5.5 0 0 1 11 0M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2" />
                  </svg>
                </span>
                {t("cameraBackground")}
              </button>
            )}
            {usesNativeVoice() && (
              <button type="button" className="mobile-bs-action" onClick={() => openPage("route")}>
                <span className="mobile-bs-action-icon">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12" />
                  </svg>
                </span>
                {pageTitle.route}
              </button>
            )}
            {!nativeCall && (
              <>
                <button type="button" className="mobile-bs-action" onClick={() => openPage("input")}>
                  <span className="mobile-bs-action-icon">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 1a4 4 0 0 0-4 4v6a4 4 0 0 0 8 0V5a4 4 0 0 0-4-4zM6 10a1 1 0 0 0-2 0 8 8 0 0 0 7 7.9V21H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-3.1A8 8 0 0 0 20 10a1 1 0 1 0-2 0 6 6 0 0 1-12 0z" />
                    </svg>
                  </span>
                  {t("micOptions")}
                </button>
                <button type="button" className="mobile-bs-action" onClick={() => openPage("output")}>
                  <span className="mobile-bs-action-icon">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M3 12a9 9 0 0 1 18 0v5a4 4 0 0 1-4 4h-1a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3v-1a7 7 0 0 0-14 0v1h3a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H7a4 4 0 0 1-4-4v-5z" />
                    </svg>
                  </span>
                  {t("outputOptions")}
                </button>
                <button type="button" className="mobile-bs-action" onClick={() => openPage("quality")}>
                  <span className="mobile-bs-action-icon">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M3 4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6v2H7a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2h-2v-2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H3z" />
                    </svg>
                  </span>
                  {t("screenShareOptions")}
                </button>
              </>
            )}
            <button type="button" className="mobile-bs-action" onClick={() => openPage("soundboard")}>
              <span className="mobile-bs-action-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6zM10 19a2 2 0 1 1 0-4 2 2 0 0 1 0 4z" />
                </svg>
              </span>
              {tSb("soundboard")}
            </button>
          </div>
        )}
      </MobileBottomSheet>

    </>
  );
}

export default MoreControl;
