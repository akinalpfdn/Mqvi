import { useTranslation } from "react-i18next";
import { useCameraEffectStore } from "../../../stores/cameraEffectStore";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";
import { offersCameraEffects } from "../../../camera/effectSupport";
import { isCapacitor } from "../../../utils/constants";
import { useContextMenu } from "../../../hooks/useContextMenu";
import ContextMenu from "../../shared/ContextMenu";
import CameraPicker from "./CameraPicker";
import MediaToggleIcon from "./MediaToggleIcon";
import { VOICE_CONTROL_CLASSES, controlClass, type MediaOptions, type VoiceControlVariant } from "./voiceControlClasses";

type CameraControlProps = {
  variant: VoiceControlVariant;
  options?: MediaOptions;
};

export default function CameraControl({ variant, options = "arrow" }: CameraControlProps) {
  const { t } = useTranslation("common");
  const { t: tv } = useTranslation("voice");
  const { controls, denied } = useRoomCameraStore();

  const { menuState, openMenu, closeMenu } = useContextMenu();
  const contextMenu = options === "context";
  const classes = VOICE_CONTROL_CLASSES[variant];
  const disabled = !controls || controls.busy;
  const on = controls?.on ?? false;
  function chooseCamera(event: React.MouseEvent<HTMLButtonElement>) {
    if (!controls) return;
    const choices = [
      { id: "", label: t("defaultCamera") },
      ...controls.devices.map((device, i) => ({
        id: device.deviceId, label: device.label || t("cameraDevice", { number: i + 1 }),
      })),
    ];
    openMenu(event, [
      ...choices.map(({ id, label }) => ({
        label: controls.deviceId === id ? `✓ ${label}` : label,
        onClick: () => controls.select(id),
      })),
      { label: tv("cameraBackgroundOpen"), separator: true, onClick: useCameraEffectStore.getState().openPicker },
    ]);
  }
  return (
    <div className={classes.group + " camera-control"} aria-hidden={denied}
      data-tour={variant === "userBar" && contextMenu ? "voice-camera" : undefined}>
      <button type="button" className={controlClass(classes.button, classes.off, !on)}
        aria-expanded={contextMenu && variant === "room" ? menuState.isOpen : undefined}
        onContextMenu={contextMenu ? chooseCamera : undefined}
        disabled={disabled} onClick={controls?.toggle}
        title={t("toggleCamera")} aria-label={t("toggleCamera")} aria-pressed={on}>
        <MediaToggleIcon kind="camera" off={!on} />
      </button>
      {contextMenu && menuState.isOpen && <ContextMenu state={menuState} onClose={closeMenu} />}
      {options === "arrow" && !isCapacitor() && (
        <CameraPicker className={classes.chevron} />
      )}
      {/* A tablet has no more menu, and its camera list is the flip button's job. */}
      {options === "arrow" && isCapacitor() && offersCameraEffects() && (
        <button type="button" className={classes.chevron} disabled={disabled} title={tv("cameraBackground")}
          aria-label={tv("cameraBackground")} onClick={useCameraEffectStore.getState().openPicker}>
          <svg width="12" height="12" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><path d="M2 3l3 4 3-4H2z" /></svg>
        </button>
      )}
    </div>
  );
}
