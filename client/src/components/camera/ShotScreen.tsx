/** The app's own camera on phones. The camera's picture lies under the page, which shows only this screen meanwhile. */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useConfirm } from "../../hooks/useConfirm";
import { useShotCameraStore, type ShotRequest } from "../../stores/shotCameraStore";
import { useUIStore } from "../../stores/uiStore";
import { BackPriority } from "../../utils/backStack";
import ShotStrip from "./ShotStrip";
import ShotTrouble from "./ShotTrouble";
import ShutterButton from "./ShutterButton";
import { useShotCamera } from "./useShotCamera";
import "./shot.css";

const OPEN_CLASS = "shot-open";
/** The zoom slider stays this long after the last touch. */
const ZOOM_SHOWN_MS = 2500;
/** A finger that moved less than this meant a point to focus on. */
const TAP_SLOP = 10;

const time = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
/** Turns an icon against the phone, the short way round. */
const upright = (tilt: number) => (tilt > 180 ? 360 - tilt : -tilt);
const distance = (a: React.Touch, b: React.Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

function ShotScreen({ request }: { request: ShotRequest }) {
  const { t } = useTranslation("chat");
  const confirm = useConfirm();
  const finish = useShotCameraStore((s) => s.finish);
  // A phone's page stays upright; a tablet's turns by itself.
  const isPhone = useUIStore((s) => s.singleConversation);
  const [picture, setPicture] = useState<HTMLDivElement | null>(null);
  const shot = useShotCamera(request, picture);
  const { lens, trouble, zoom, recordedMs, taken } = shot;
  const isRecording = recordedMs !== null;
  const [point, setPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [isZooming, setIsZooming] = useState(false);
  const zoomTimer = useRef(0);
  const pinch = useRef<{ from: number; zoom: number } | null>(null);
  const tap = useRef<{ x: number; y: number } | null>(null);
  const slideFrom = useRef(1);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add(OPEN_CLASS);
    return () => root.classList.remove(OPEN_CLASS);
  }, []);
  useEffect(() => () => clearTimeout(zoomTimer.current), []);

  async function leave() {
    if (isRecording) return shot.stop();
    if (taken.length && !await confirm({
      message: t("shotDiscard", { count: taken.length }), confirmLabel: t("shotDiscardYes"), danger: true,
    })) return;
    finish({ files: [], system: false });
  }
  useBackHandler(() => void leave(), true, BackPriority.Layer);

  function zoomTo(ratio: number) {
    shot.zoomTo(ratio);
    setIsZooming(true);
    clearTimeout(zoomTimer.current);
    zoomTimer.current = window.setTimeout(() => setIsZooming(false), ZOOM_SHOWN_MS);
  }

  function handleTouchStart(e: React.TouchEvent) {
    if (e.touches.length === 2) {
      pinch.current = { from: distance(e.touches[0], e.touches[1]), zoom };
      tap.current = null;
    } else if (e.touches.length === 1) tap.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (pinch.current && e.touches.length === 2) {
      zoomTo(pinch.current.zoom * distance(e.touches[0], e.touches[1]) / Math.max(1, pinch.current.from));
    } else if (tap.current && Math.hypot(e.touches[0].clientX - tap.current.x, e.touches[0].clientY - tap.current.y) > TAP_SLOP) {
      tap.current = null;
    }
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (e.touches.length < 2) pinch.current = null;
    if (e.touches.length || !tap.current || !picture || !lens) return;
    const { x, y } = tap.current;
    tap.current = null;
    const box = picture.getBoundingClientRect();
    shot.focus(x, y);
    setPoint((last) => ({ x: x - box.left, y: y - box.top, key: (last?.key ?? 0) + 1 }));
  }

  // Equal steps of the slider are equal steps to the eye.
  const span = lens ? Math.log(lens.maxZoom / lens.minZoom) : 0;
  const zoomAt = (part: number, from: number) => from * Math.exp(part * (lens ? Math.log(lens.maxZoom / from) : 0));
  const hint = t(shot.isFull ? "shotFull" : shot.photosOnly ? "shotPhotosOnly" : "shotHint");

  return createPortal(
    <section className="shot-screen" role="dialog" aria-modal="true" aria-label={t("attachCamera")} data-ready={!!lens}
      style={{ "--shot-tilt": `${isPhone ? upright(shot.tilt) : 0}deg` } as React.CSSProperties}>
      <div className="shot-picture" ref={setPicture} onTouchStart={handleTouchStart} onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd} onTouchCancel={() => { pinch.current = null; tap.current = null; }}>
        {point && <span key={point.key} className="shot-focus" style={{ left: point.x, top: point.y }} onAnimationEnd={() => setPoint(null)} />}
        {trouble && <ShotTrouble trouble={trouble} onRetry={shot.retry} onSettings={shot.openSettings}
          onSystem={() => finish({ files: taken.map((one) => one.file), system: true })} />}
      </div>

      <header className="shot-top">
        <button type="button" className="shot-btn" aria-label={t("common:close")} onClick={() => void leave()} data-hidden={isRecording} inert={isRecording}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
        </button>
        {isRecording && <span className="shot-time" role="timer">{time(recordedMs)}</span>}
        {lens?.hasFlash ? (
          <button type="button" className="shot-btn" data-on={shot.flash !== "off"} aria-label={t(`shotFlash_${shot.flash}`)}
            title={t(`shotFlash_${shot.flash}`)} onClick={shot.nextFlash}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M13 2 5 13.5h6L10 22l9-12h-6.5z" />
              {shot.flash === "off" && <path d="m3 3 18 18" />}
            </svg>
            {shot.flash === "auto" && <span aria-hidden="true">A</span>}
          </button>
        ) : <span className="shot-btn" aria-hidden="true" />}
      </header>

      <footer className="shot-bottom">
        {lens && lens.maxZoom > lens.minZoom && (
          <div className="shot-zoom">
            {isZooming && <input type="range" min={0} max={1} step={0.005} aria-label={t("shotZoom")}
              value={span ? Math.log(zoom / lens.minZoom) / span : 0}
              onChange={(e) => zoomTo(lens.minZoom * Math.exp(Number(e.target.value) * span))} />}
            <button type="button" aria-label={t("shotZoom")} onClick={() => zoomTo(isZooming ? 1 : zoom)}>
              {zoom.toFixed(1).replace(/\.0$/, "")}×
            </button>
          </div>
        )}
        {!isRecording && <ShotStrip taken={taken} onRemove={shot.remove} />}
        <div className="shot-controls">
          {lens?.canTurn ? (
            <button type="button" className="shot-btn" aria-label={t("shotTurn")} title={t("shotTurn")} onClick={shot.turn}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4M4 13a8 8 0 0 0 14.3 4M5 3v4.5h4.5M19 21v-4.5h-4.5" /></svg>
            </button>
          ) : <span className="shot-btn" aria-hidden="true" />}
          <ShutterButton disabled={!shot.canShoot || shot.isTaking} isRecording={isRecording} onPhoto={() => void shot.take()}
            onHold={(isHeld) => { slideFrom.current = zoom; void shot.record(isHeld); }} onRelease={shot.stop}
            onSlide={(part) => { if (isRecording) zoomTo(zoomAt(part, slideFrom.current)); }} />
          {taken.length > 0 && !isRecording ? (
            <button type="button" className="shot-done" onClick={() => finish({ files: taken.map((one) => one.file), system: false })}>
              {t("shotAdd", { count: taken.length })}
            </button>
          ) : <span className="shot-btn" aria-hidden="true" />}
        </div>
        <p className="shot-hint" data-hidden={isRecording}>{hint}</p>
      </footer>
    </section>,
    document.body,
  );
}

/** Mounted once. A screen that goes away with the session answers whoever asked for it. */
export default function ShotScreenHost() {
  const request = useShotCameraStore((s) => s.request);
  useEffect(() => () => useShotCameraStore.getState().finish({ files: [], system: false }), []);
  return request && <ShotScreen request={request} />;
}
