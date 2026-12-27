/**
 * AudioRouteControl — the phone app's deafen button, which is also a vertical wheel of audio outputs. A tap
 * deafens, as on every other layout. A pull turns the wheel and opens it large above the bar; holding
 * opens it too, for whoever cannot pull. It shows the device playing, with the one before and the one
 * after peeking out from behind it. The output changes when the wheel comes to rest, not on the way.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveDeafened } from "../../../hooks/useActiveAudio";
import { useWheel } from "../../../hooks/useWheel";
import { useNativeAudioRouteStore } from "../../../stores/nativeAudioRouteStore";
import { useToastStore } from "../../../stores/toastStore";
import type { NativeAudioRoute } from "../../../utils/nativePlugins";
import { wheelIndex, wheelOffset } from "../../../utils/wheel";
import AudioRouteIcon from "./AudioRouteIcon";
import AudioRoutePopup from "./AudioRoutePopup";
import DeafenControl from "./DeafenControl";
import { VOICE_CONTROL_CLASSES, controlClass } from "./voiceControlClasses";
import "./AudioRouteControl.css";

/** How long the wheel stays open after it came to rest. */
const CLOSE_AFTER_MS = 900;
const AUTOMATIC = "automatic";

type RouteOption = NativeAudioRoute["devices"][number];

type AudioRouteControlProps = { onToggleDeafen: () => void; locked: boolean };

export default function AudioRouteControl(props: AudioRouteControlProps) {
  const route = useNativeAudioRouteStore((s) => s.route);
  const options = useMemo(() => route?.status === "active" ? route.devices.filter((d) => d.selectable) : [], [route]);
  // One wheel per room: a choice made for the last one must not reach this one.
  return route && options.length > 0
    ? <RouteWheel key={route.generation} route={route} options={options} {...props} />
    : <DeafenControl variant="room" showOptions={false} {...props} />;
}

function RouteWheel({ route, options, onToggleDeafen, locked }: AudioRouteControlProps & { route: NativeAudioRoute; options: RouteOption[] }) {
  const { t } = useTranslation("settings");
  const { t: tv } = useTranslation("voice");
  const isDeafened = useActiveDeafened() || locked;
  const error = useNativeAudioRouteStore((s) => s.error);
  const select = useNativeAudioRouteStore((s) => s.select);
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  /** A pull ended here: the popup closes by itself. */
  const [hasRested, setHasRested] = useState(false);
  /** Chosen here, until the phone's next word on it. */
  const [chosen, setChosen] = useState<{ id: string; revision: number } | null>(null);
  const awaitsAnswer = useRef(false);

  const ids = useMemo(() => options.map((option) => option.id), [options]);
  const playing = route.devices.find((device) => device.id === route.currentId);
  const waiting = chosen?.revision === route.revision && !error ? chosen.id : null;
  const pendingId = route.pendingId ?? waiting;
  const isAutomatic = route.preferred.kind === AUTOMATIC || route.preferred.id === null;
  const isSavedMissing = isAutomatic && route.preferred.kind !== AUTOMATIC;
  const settled = isAutomatic ? options.find((option) => option.kind === AUTOMATIC)
    : options.find((option) => option.id === route.currentId) ?? options.find((option) => option.id === route.preferred.id);
  const restId = (pendingId && ids.includes(pendingId) ? pendingId : settled?.id) ?? ids[0];

  const choose = (id: string) => {
    if (id === route.preferred.id) return;
    awaitsAnswer.current = true;
    setChosen({ id, revision: route.revision });
    select(id, route.generation);
  };
  const open = () => {
    setIsOpen(true);
    setHasRested(false);
  };
  const wheel = useWheel({
    ids, restId,
    onPull: open,
    onRest: (id, from) => {
      setHasRested(true);
      if (id !== from) choose(id);
    },
  });
  const close = () => {
    setIsOpen(false);
    wheel.stop();
  };

  useEffect(() => {
    if (!isOpen || !hasRested || wheel.isMoving || pendingId || error) return;
    const timer = setTimeout(() => setIsOpen(false), CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isOpen, hasRested, wheel.isMoving, pendingId, error]);

  // The popup says it while open; closed, nothing else would.
  useEffect(() => {
    if (pendingId || !awaitsAnswer.current) return;
    awaitsAnswer.current = false;
    if (error === "select" && !isOpen) useToastStore.getState().addToast("error", t("audioRoute.failed"));
  }, [error, pendingId, isOpen, t]);

  const nameOf = (option: { name?: string; kind: RouteOption["kind"] }) => option.name || t(`audioRoute.${option.kind}`);
  const middle = options[wheelIndex(Math.round(wheel.position), options.length)];
  const inUse = playing && t("audioRoute.current", { device: nameOf(playing) });
  const showsAutomatic = middle.kind === AUTOMATIC && !pendingId && !wheel.isMoving;
  const value = showsAutomatic && playing ? t("audioRoute.automaticUsing", { device: nameOf(playing) }) : nameOf(middle);
  const deafen = tv(locked ? "serverDeafened" : isDeafened ? "undeafen" : "deafen");
  const { group, button: base, on, off } = VOICE_CONTROL_CLASSES.room;

  // Still, the button is about what is heard, whoever chose it: only real outputs, around the one playing.
  // Automatic is a choice, not an output, and shows only while the wheel turns.
  const pending = options.find((option) => option.id === pendingId && option.kind !== AUTOMATIC);
  const heard = pending ?? playing ?? options.find((option) => option.kind !== AUTOMATIC);
  const outputs = route.devices.filter((d) => d.kind !== AUTOMATIC && (d.selectable || d === heard));
  const heardAt = heard ? outputs.indexOf(heard) : -1;
  const slots = wheel.isMoving || heardAt < 0
    ? options.map((option, i) => ({ key: option.id, option, at: wheelOffset(i, wheel.position, options.length), isMiddle: option === middle }))
    : outputs.map((option, i) => ({ key: option.id, option, at: wheelOffset(i, heardAt, outputs.length), isMiddle: option === heard }));
  // Of two outputs the other one is both before and after.
  if (!wheel.isMoving && slots.length === 2) {
    const other = slots.find((slot) => !slot.isMiddle);
    if (other) slots.push({ ...other, key: `${other.key}-again`, at: -other.at });
  }

  return (
    <div className={group}>
      <button ref={setButton} type="button" className={`${controlClass(controlClass(base, off, isDeafened), on, isOpen)} route-button`}
        data-still={wheel.isMoving ? undefined : ""} data-pending={pendingId ? "" : undefined} aria-expanded={isOpen} aria-pressed={isDeafened} disabled={locked}
        title={deafen} aria-label={`${deafen}. ${t("audioRoute.control", { device: value })}`}
        onPointerDown={(event) => wheel.grab(event, open)}
        // The page behind follows sideways pulls that start on it.
        onTouchStart={(event) => event.stopPropagation()}
        onClick={() => {
          if (wheel.endsPull()) return;
          if (isOpen) close();
          else onToggleDeafen();
        }}>
        {slots.map(({ key, option, at, isMiddle }) => (
          <span key={key} className="route-item" data-device={option.kind} data-middle={isMiddle || undefined} style={slotStyle(at)}>
            <AudioRouteIcon kind={option.kind} off={isMiddle && isDeafened} />
          </span>
        ))}
      </button>
      {isOpen && button && (
        <AudioRoutePopup anchorEl={button} onClose={close} onPointerDown={(event) => wheel.grab(event)}>
          <div className="route-wheel" data-still={wheel.isMoving ? undefined : ""} role="radiogroup" aria-label={t("audioRoute.title")}>
            {options.map((option, i) => (
              <button key={option.id} type="button" role="radio" className="route-option"
                data-middle={option === middle || undefined} style={slotStyle(wheelOffset(i, wheel.position, options.length))}
                aria-checked={option.id === restId} aria-label={nameOf(option)}
                onClick={() => {
                  if (wheel.endsPull()) return;
                  choose(option.id);
                  close();
                }}>
                <AudioRouteIcon kind={option.kind} />
              </button>
            ))}
          </div>
          <div className="route-text">
            <span className="route-name">{nameOf(middle)}</span>
            {pendingId && !wheel.isMoving ? <span className="route-note" role="status">{t("audioRoute.pending")}</span>
              : error === "select" ? <span className="route-note" role="alert">{t("audioRoute.failed")}</span>
                : middle.kind === AUTOMATIC && isSavedMissing ? <span className="route-note">{t("audioRoute.fallback")}</span>
                  : middle.kind === AUTOMATIC && inUse && <span className="route-note">{inUse}</span>}
          </div>
        </AudioRoutePopup>
      )}
    </div>
  );
}

/** An option's distance from the middle, in slots, for the stylesheet. */
function slotStyle(at: number): React.CSSProperties & { "--at": string } {
  return { "--at": at.toFixed(3) };
}
