/**
 * AudioRouteControl — the audio output in the phone app's call bar: one button that is a vertical wheel.
 * It shows the device playing with its neighbours; a pull turns it and opens the wheel large above the
 * bar, a tap only opens it. The output changes when the wheel comes to rest, not on the way.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWheel } from "../../../hooks/useWheel";
import { useNativeAudioRouteStore } from "../../../stores/nativeAudioRouteStore";
import { useToastStore } from "../../../stores/toastStore";
import type { NativeAudioRoute } from "../../../utils/nativePlugins";
import { wheelIndex, wheelOffset } from "../../../utils/wheel";
import AudioRouteIcon from "./AudioRouteIcon";
import AudioRoutePopup from "./AudioRoutePopup";
import { VOICE_CONTROL_CLASSES, controlClass } from "./voiceControlClasses";
import "./AudioRouteControl.css";

/** How long the wheel stays open after it came to rest. */
const CLOSE_AFTER_MS = 900;
const AUTOMATIC = "automatic";

type RouteOption = NativeAudioRoute["devices"][number];

export default function AudioRouteControl() {
  const route = useNativeAudioRouteStore((s) => s.route);
  const options = useMemo(() => route?.status === "active" ? route.devices.filter((d) => d.selectable) : [], [route]);
  // One wheel per room: a choice made for the last one must not reach this one.
  return route && options.length > 0
    ? <RouteWheel key={route.generation} route={route} options={options} />
    : <RouteUnavailable />;
}

/** Before there is audio, or when the phone's outputs could not be read. */
function RouteUnavailable() {
  const { t } = useTranslation("settings");
  const { route, error, refresh } = useNativeAudioRouteStore();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const reason = error === "read" ? "audioRoute.retry" : route ? "audioRoute.waiting" : "loading";
  const { group, button: base, on } = VOICE_CONTROL_CLASSES.room;
  return (
    <div className={group}>
      <button ref={setButton} type="button" className={controlClass(base, on, isOpen)} data-unavailable=""
        aria-label={t("audioRoute.title")} title={t("audioRoute.title")} aria-expanded={isOpen}
        onClick={() => {
          if (error === "read") void refresh();
          setIsOpen((open) => error === "read" || !open);
        }}>
        <AudioRouteIcon kind="speaker" />
      </button>
      {isOpen && button && (
        <AudioRoutePopup anchorEl={button} onClose={() => setIsOpen(false)}>
          <p className="route-reason" role="status">{t(reason)}</p>
        </AudioRoutePopup>
      )}
    </div>
  );
}

function RouteWheel({ route, options }: { route: NativeAudioRoute; options: RouteOption[] }) {
  const { t } = useTranslation("settings");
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
  const wheel = useWheel({
    ids, restId,
    onPull: () => {
      setIsOpen(true);
      setHasRested(false);
    },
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
  const { group, button: base, on } = VOICE_CONTROL_CLASSES.room;

  // At rest the button shows what is heard, whoever chose it.
  const heard = !wheel.isMoving && !pendingId && playing ? playing.kind : middle.kind;

  return (
    <div className={group}>
      <button ref={setButton} type="button" className={`${controlClass(base, on, isOpen)} route-button`}
        data-pending={pendingId ? "" : undefined} aria-expanded={isOpen} title={t("audioRoute.title")}
        aria-label={t("audioRoute.control", { device: value })}
        onPointerDown={wheel.grab}
        // The page behind follows sideways pulls that start on it.
        onTouchStart={(event) => event.stopPropagation()}
        onClick={() => {
          if (wheel.wasPull()) return;
          setHasRested(false);
          if (isOpen) close();
          else setIsOpen(true);
        }}>
        <WheelItems options={options} position={wheel.position}
          iconOf={(option) => option === middle ? heard : option.kind} />
        {showsAutomatic && <span className="route-auto"><AudioRouteIcon kind={AUTOMATIC} /></span>}
      </button>
      {isOpen && button && (
        <AudioRoutePopup anchorEl={button} onClose={close} onPointerDown={wheel.grab}>
          <div className="route-wheel" role="radiogroup" aria-label={t("audioRoute.title")}>
            <WheelItems options={options} position={wheel.position} iconOf={(option) => option.kind}
              wrap={(option, content, style) => (
                <button key={option.id} type="button" role="radio" className="route-option" style={style}
                  aria-checked={option.id === restId} aria-label={nameOf(option)}
                  onClick={() => {
                    if (wheel.wasPull()) return;
                    choose(option.id);
                    close();
                  }}>
                  {content}
                </button>
              )} />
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

type SlotStyle = React.CSSProperties & { "--at": string };

/** Every option at its distance from the middle, in slots. */
function WheelItems({ options, position, iconOf, wrap }: {
  options: RouteOption[];
  position: number;
  iconOf: (option: RouteOption) => RouteOption["kind"];
  wrap?: (option: RouteOption, icon: React.ReactNode, style: SlotStyle) => React.ReactNode;
}) {
  return options.map((option, index) => {
    const style: SlotStyle = { "--at": wheelOffset(index, position, options.length).toFixed(3) };
    const icon = <AudioRouteIcon kind={iconOf(option)} />;
    return wrap ? wrap(option, icon, style) : <span key={option.id} className="route-item" style={style}>{icon}</span>;
  });
}
