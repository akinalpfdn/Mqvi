import { useTranslation } from "react-i18next";
import { useRoomCameraStore } from "../../../stores/roomCameraStore";
import { isCapacitor } from "../../../utils/constants";
import { useContextMenu } from "../../../hooks/useContextMenu";
import ContextMenu from "../../shared/ContextMenu";
import CameraPicker from "./CameraPicker";
import MediaToggleIcon from "./MediaToggleIcon";
import { VOICE_CONTROL_CLASSES, controlClass, type VoiceControlVariant } from "./voiceControlClasses";

type CameraControlProps = {
  variant: VoiceControlVariant;
  showOptions?: boolean;
};

export default function CameraControl({ variant, showOptions = true }: CameraControlProps) {
  const { t } = useTranslation("common");
  const { controls, denied } = useRoomCameraStore();

  const { menuState, openMenu, closeMenu } = useContextMenu();
  const compact = variant === "userBar" && !showOptions;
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
    openMenu(event, choices.map(({ id, label }) => ({
      label: controls.deviceId === id ? `✓ ${label}` : label,
      onClick: () => controls.select(id),
    })));
  }
  return (
    <div className={classes.group + " camera-control"} aria-hidden={denied}>
      <button type="button" className={controlClass(classes.button, classes.off, !on)}
        onContextMenu={compact ? chooseCamera : undefined}
        disabled={disabled} onClick={controls?.toggle}
        title={t("toggleCamera")} aria-label={t("toggleCamera")} aria-pressed={on}>
        <MediaToggleIcon kind="camera" off={!on} />
      </button>
      {compact && menuState.isOpen && <ContextMenu state={menuState} onClose={closeMenu} />}
      {showOptions && !isCapacitor() && (
        <CameraPicker className={classes.chevron} />
      )}
    </div>
  );
}
