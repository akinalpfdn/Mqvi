/** The app's own camera on phones. The camera's picture lies under the page, which shows only this screen meanwhile. */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useBackHandler } from "../../hooks/useBackHandler";
import { useNativePick } from "../../hooks/useNativePick";
import { useConfirm } from "../../hooks/useConfirm";
import { discardVideos, hasVideoEdit } from "../../native/videoEdit";
import { useConfirmStore } from "../../stores/confirmStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useShotCameraStore, type ShotRequest } from "../../stores/shotCameraStore";
import { useUIStore } from "../../stores/uiStore";
import { BackPriority } from "../../utils/backStack";
import ShotStrip from "./ShotStrip";
import ShotTrouble from "./ShotTrouble";
import ShutterButton from "./ShutterButton";
import { useShotCamera } from "./useShotCamera";
import { useShotGallery } from "./useShotGallery";
import "./shot.css";

const OPEN_CLASS = "shot-open";
/** The zoom slider stays this long after the last touch. */
const ZOOM_SHOWN_MS = 2500;
/** A finger that moved less than this meant a point to focus on. */
const TAP_SLOP = 10;
/** The line over the gallery, pulled this far, makes it large or low. */
const PULL = 16;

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
  /** Marked in the gallery, with the file still on the way. */
  const [arriving, setArriving] = useState<string[]>([]);
  const shot = useShotCamera(request, picture, arriving.length);
  const { lens, trouble, zoom, recordedMs, taken } = shot;
  const isRecording = recordedMs !== null;
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [isLarge, setIsLarge] = useState(false);
  const isAsking = useConfirmStore((s) => !!s.options);
  const isRinging = useP2PCallStore((s) => !!s.incomingCall);
  const gallery = useShotGallery(request, {
    place: row, isLarge, isCovered: isRecording || isAsking || isRinging, shots: taken.filter((one) => !one.galleryId).length,
    arriving, onArriving: setArriving, onMedia: shot.addMedia, onUnpicked: shot.removeFromGallery, onLarge: setIsLarge,
  });
  const [point, setPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [isZooming, setIsZooming] = useState(false);
  const zoomTimer = useRef(0);
  const pinch = useRef<{ from: number; zoom: number } | null>(null);
  const tap = useRef<{ x: number; y: number } | null>(null);
  const slideFrom = useRef(1);
  const pullFrom = useRef(0);
  const pickNative = useNativePick();
  const [isPicking, setIsPicking] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add(OPEN_CLASS);
    return () => root.classList.remove(OPEN_CLASS);
  }, []);
  useEffect(() => () => clearTimeout(zoomTimer.current), []);

  async function leave() {
    if (isLarge) return setIsLarge(false);
    if (isRecording) return shot.stop();
    if (taken.length && !await confirm({
      message: t("shotDiscard", { count: taken.length }), confirmLabel: t("shotDiscardYes"), danger: true,
    })) return;
    finish({ files: [], system: false });
  }
  useBackHandler(() => void leave(), true, BackPriority.Layer);

  /** What is picked joins what was taken, and the screen is done. Nothing picked: it goes on. */
  async function openGallery() {
    if (isPicking) return;
    setIsPicking(true);
    const media = await pickNative(request.photosOnly ? "images" : "media", request.maxBytes, request.maxFiles - taken.length, hasVideoEdit());
    setIsPicking(false);
    // Another request may have the screen by now.
    if (!media.length) return;
    if (useShotCameraStore.getState().request === request) finish({ files: [...shot.passOn(), ...media], system: false });
    else discardVideos(media);
  }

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
  const hint = t(shot.isFull ? "shotFull" : request.photosOnly ? "shotPhotoHint" : shot.inCall ? "shotPhotosOnly" : "shotHint");

  return createPortal(
    <section className="shot-screen" data-large={isLarge} role="dialog" aria-modal="true" aria-label={t("attachCamera")} data-ready={!!lens}
      style={{ "--shot-tilt": `${isPhone ? upright(shot.tilt) : 0}deg` } as React.CSSProperties}>
      <div className="shot-picture" ref={setPicture} onTouchStart={handleTouchStart} onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd} onTouchCancel={() => { pinch.current = null; tap.current = null; }}>
        {point && <span key={point.key} className="shot-focus" style={{ left: point.x, top: point.y }} onAnimationEnd={() => setPoint(null)} />}
        {trouble && <ShotTrouble trouble={trouble} onRetry={shot.retry} onSettings={shot.openSettings}
          onSystem={() => finish({ files: shot.passOn(), system: true })} />}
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
        {!isRecording && taken.length + arriving.length > 0 && (
          <div className="shot-taken">
            <ShotStrip taken={taken} arriving={arriving.length} onRemove={(one) => {
              shot.remove(one.id);
              if (one.galleryId) gallery.drop(one.galleryId);
            }} />
            <button type="button" className="shot-next" disabled={arriving.length > 0} aria-label={t("shotAdd", { count: taken.length })} title={t("shotAdd", { count: taken.length })}
              onClick={() => finish({ files: shot.passOn(), system: false })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
              <span aria-hidden="true">{taken.length}</span>
            </button>
          </div>
        )}
        {gallery.canGrow && !isRecording && (
          <button type="button" className="shot-grow" aria-expanded={isLarge} aria-label={t(isLarge ? "shotGalleryLess" : "shotGalleryMore")}
            title={t(isLarge ? "shotGalleryLess" : "shotGalleryMore")} onClick={() => setIsLarge(!isLarge)}
            onTouchStart={(e) => { pullFrom.current = e.touches[0].clientY; }}
            onTouchMove={(e) => {
              const by = pullFrom.current - e.touches[0].clientY;
              if (Math.abs(by) > PULL) setIsLarge(by > 0);
            }}><span /></button>
        )}
        {gallery.isThere && <div ref={setRow} className="shot-gallery" data-hidden={isRecording} data-grows={gallery.canGrow} />}
        <div className="shot-controls">
          <button type="button" className="shot-btn" aria-label={t("attachGallery")} title={t("attachGallery")} data-hidden={isRecording}
            inert={isRecording || isPicking} disabled={shot.isFull || arriving.length > 0} onClick={() => void openGallery()}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM21 15l-5-5L5 21" /><circle cx="8.5" cy="8.5" r="1.5" /></svg>
          </button>
          <ShutterButton disabled={!shot.canShoot || shot.isTaking} isRecording={isRecording} onPhoto={() => void shot.take()}
            onHold={(isHeld) => { slideFrom.current = zoom; void shot.record(isHeld); }} onRelease={shot.stop}
            onSlide={(part) => { if (isRecording) zoomTo(zoomAt(part, slideFrom.current)); }} />
          {lens?.canTurn ? (
            <button type="button" className="shot-btn" aria-label={t("shotTurn")} title={t("shotTurn")} onClick={shot.turn}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4M4 13a8 8 0 0 0 14.3 4M5 3v4.5h4.5M19 21v-4.5h-4.5" /></svg>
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
