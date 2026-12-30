import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { boxOf, readShot, ShotCamera, shotFailure, type Ending, type Flash, type Lens, type NativeShot, type ShotFailure } from "../../native/shotCamera";
import type { ShotRequest } from "../../stores/shotCameraStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore } from "../../stores/voiceStore";

export type Taken = { id: number; file: File; url: string; isVideo: boolean; /** Its mark in the phone's gallery. */ galleryId?: string };
type Trouble = Extract<ShotFailure, "denied" | "blocked" | "failed"> | "inUse";

const ENDINGS: Partial<Record<Ending, string>> = {
  size: "shotEndedSize", storage: "shotEndedStorage", interrupted: "shotEndedInterrupted", failed: "shotVideoFailed",
};
const FLASHES: Flash[] = ["off", "auto", "on"];

/**
 * The camera of an open photo screen: what it can do now, what was shot, and what is in the way. `arriving` counts files
 * from the gallery that take room already.
 */
export function useShotCamera(request: ShotRequest, picture: HTMLElement | null, arriving: number) {
  const { t } = useTranslation("chat");
  const addToast = useToastStore((s) => s.addToast);
  const inCall = useP2PCallStore((s) => !!(s.activeCall || s._adoptCandidate));
  const inVoice = useVoiceStore((s) => !!s.currentVoiceChannelId);
  /** The call has the microphone. */
  const photosOnly = inCall || inVoice;

  const [lens, setLens] = useState<Lens | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [flash, setFlash] = useState<Flash>("off");
  const [zoom, setZoom] = useState(1);
  const [tilt, setTilt] = useState(0);
  const [taken, setTaken] = useState<Taken[]>([]);
  const [isTaking, setIsTaking] = useState(false);
  /** Milliseconds, null while nothing is recorded. */
  const [recordedMs, setRecordedMs] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const isMounted = useRef(true);
  const front = useRef(false);
  const nextId = useRef(0);
  const urls = useRef(new Set<string>());
  const isRecording = useRef(false);
  const wasSilentTold = useRef(false);

  const addFile = useCallback((file: File, galleryId?: string) => {
    const url = URL.createObjectURL(file);
    urls.current.add(url);
    const id = nextId.current++;
    setTaken((now) => [...now, { id, file, url, isVideo: file.type.startsWith("video/"), galleryId }]);
  }, []);

  const add = useCallback(async (shot: NativeShot) => {
    try {
      const file = await readShot(shot);
      if (isMounted.current) addFile(file);
    } catch (err) {
      console.error("[shotCamera] a shot could not be read:", err);
      if (isMounted.current) addToast("error", t("shotFailed"));
    }
  }, [addFile, addToast, t]);

  useEffect(() => {
    isMounted.current = true;
    const known = urls.current;
    return () => {
      isMounted.current = false;
      for (const url of known) URL.revokeObjectURL(url);
      known.clear();
    };
  }, []);

  useEffect(() => {
    if (!picture) return;
    let disposed = false;
    const handles = [
      ShotCamera.addListener("shotState", (event) => {
        if (disposed) return;
        if (event.state === "ready") {
          front.current = event.front;
          setLens(event);
          setZoom(Math.min(Math.max(1, event.minZoom), event.maxZoom));
          setTrouble(null);
        } else if (event.state === "free") setTrouble(null);
        else setTrouble(event.state === "blocked" ? "inUse" : "failed");
      }),
      ShotCamera.addListener("shotTime", ({ ms }) => { if (!disposed && isRecording.current) setRecordedMs(ms); }),
      ShotCamera.addListener("shotTilt", ({ degrees }) => { if (!disposed) setTilt(degrees); }),
      ShotCamera.addListener("shotRecorded", ({ shot, ending }) => {
        if (disposed) return;
        isRecording.current = false;
        setRecordedMs(null);
        const said = ENDINGS[ending];
        if (said) addToast(ending === "failed" ? "error" : "info", t(said));
        if (shot) void add(shot);
      }),
    ];
    void Promise.all(handles).then(() => {
      if (disposed) return;
      return ShotCamera.open({ front: front.current, box: boxOf(picture) });
    }).catch((err) => {
      if (disposed) return;
      const why = shotFailure(err);
      setTrouble(why === "denied" || why === "blocked" ? why : "failed");
    });

    let last = "";
    const follow = () => {
      const box = boxOf(picture);
      const key = Object.values(box).join();
      if (key === last || box.width < 1 || box.height < 1) return;
      if (last) void ShotCamera.place({ box }).catch(() => {});
      last = key;
    };
    follow();
    const resize = new ResizeObserver(follow);
    resize.observe(picture);
    window.addEventListener("resize", follow);

    return () => {
      disposed = true;
      isRecording.current = false;
      resize.disconnect();
      window.removeEventListener("resize", follow);
      for (const handle of handles) void handle.then((h) => h.remove()).catch(() => {});
      void ShotCamera.close().then(({ callCamera }) => {
        if (!callCamera) useToastStore.getState().addToast("error", t("common:callCameraFailed"));
      }).catch(() => {});
    };
  }, [picture, attempt, add, addToast, t]);

  // A call that starts takes the microphone; what was recorded until then stays.
  useEffect(() => {
    if (photosOnly && isRecording.current) void ShotCamera.stop().catch(() => {});
  }, [photosOnly]);

  const isFull = taken.length + arriving >= request.maxFiles;
  const canShoot = !!lens && !trouble && !isFull;

  async function take() {
    if (!canShoot || isTaking || isRecording.current) return;
    setIsTaking(true);
    try {
      await add(await ShotCamera.take());
    } catch (err) {
      if (isMounted.current) addToast("error", t(shotFailure(err) === "storage" ? "shotNoRoom" : "shotFailed"));
    } finally {
      if (isMounted.current) setIsTaking(false);
    }
  }

  /** `isHeld` tells whether the finger is still on the button when the camera is ready to record. */
  async function record(isHeld: () => boolean) {
    if (!canShoot || isRecording.current) return;
    if (photosOnly) return addToast("info", t("shotPhotosOnly"));
    try {
      const sound = await ShotCamera.sound();
      if (sound.state !== "granted" && !wasSilentTold.current) {
        wasSilentTold.current = true;
        addToast("info", t("shotSilent"));
      }
      // The system's question lifted the finger; the next press records.
      if (sound.asked || !isHeld() || !isMounted.current) return;
      isRecording.current = true;
      setRecordedMs(0);
      await ShotCamera.record({ maxBytes: request.maxBytes });
      if (!isHeld()) stop();
    } catch (err) {
      isRecording.current = false;
      if (!isMounted.current) return;
      setRecordedMs(null);
      addToast(shotFailure(err) === "busy" ? "info" : "error", t(shotFailure(err) === "busy" ? "shotPhotosOnly" : "shotVideoFailed"));
    }
  }

  /** The video comes with its event. */
  function stop() {
    if (isRecording.current) void ShotCamera.stop().catch(() => {});
  }

  function turn() {
    if (!lens?.canTurn) return;
    const next = !lens.front;
    void ShotCamera.turn({ front: next }).catch(() => {});
  }

  function nextFlash() {
    const next = FLASHES[(FLASHES.indexOf(flash) + 1) % FLASHES.length];
    setFlash(next);
    void ShotCamera.setFlash({ mode: next }).catch(() => {});
  }

  const zoomTo = useCallback((ratio: number) => {
    if (!lens) return;
    const next = Math.min(Math.max(ratio, lens.minZoom), lens.maxZoom);
    setZoom(next);
    void ShotCamera.setZoom({ ratio: next }).catch(() => {});
  }, [lens]);

  function focus(x: number, y: number) {
    if (lens) void ShotCamera.focus({ x, y }).catch(() => {});
  }

  function remove(id: number) {
    setTaken((now) => now.filter((shot) => shot.id !== id));
  }

  function removeFromGallery(galleryId: string) {
    setTaken((now) => now.filter((shot) => shot.galleryId !== galleryId));
  }

  function retry() {
    setTrouble(null);
    setLens(null);
    setAttempt((n) => n + 1);
  }

  return {
    lens, trouble, flash, zoom, tilt, taken, isTaking, recordedMs, photosOnly, isFull, canShoot,
    take, record, stop, turn, nextFlash, zoomTo, focus, addFile, remove, removeFromGallery, retry,
    openSettings: () => void ShotCamera.openSettings().catch(() => {}),
  };
}
