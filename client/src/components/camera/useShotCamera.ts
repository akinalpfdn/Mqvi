import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { boxOf, nameOfShot, readShot, ShotCamera, shotFailure, type Ending, type Flash, type Lens, type NativeShot, type ShotFailure } from "../../native/shotCamera";
import { discardVideo, discardVideos, hasVideoEdit, isPhoneVideo, urlOfVideo, type Media, type PhoneVideo } from "../../native/videoEdit";
import { useShotCameraStore, type ShotRequest } from "../../stores/shotCameraStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useToastStore } from "../../stores/toastStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { MAX_FILE_SIZE } from "../../utils/constants";

export type Taken = { id: number; media: Media; url: string; isVideo: boolean; /** Its mark in the phone's gallery. */ galleryId?: string };
type Trouble = Extract<ShotFailure, "denied" | "blocked" | "failed"> | "inUse";

const ENDINGS: Partial<Record<Ending, string>> = {
  size: "shotEndedSize", storage: "shotEndedStorage", interrupted: "shotEndedInterrupted", failed: "shotVideoFailed",
};
const FLASHES: Flash[] = ["off", "auto", "on"];

const hasDirectCall = (s: ReturnType<typeof useP2PCallStore.getState>) => !!(s.activeCall || s._adoptCandidate);
const hasVoice = (s: ReturnType<typeof useVoiceStore.getState>) => !!s.currentVoiceChannelId;
const isInCall = () => hasDirectCall(useP2PCallStore.getState()) || hasVoice(useVoiceStore.getState());

/**
 * The camera of an open photo screen: what it can do now, what was shot, and what is in the way. `arriving` counts files
 * from the gallery that take room already.
 */
export function useShotCamera(request: ShotRequest, picture: HTMLElement | null, arriving: number) {
  const { t } = useTranslation("chat");
  const addToast = useToastStore((s) => s.addToast);
  const inDirectCall = useP2PCallStore(hasDirectCall);
  const inVoice = useVoiceStore(hasVoice);
  /** It has the microphone: no videos. */
  const inCall = inDirectCall || inVoice;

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
  /** For the next opening: what `flash` shows. */
  const flashNow = useRef<Flash>("off");
  const nextId = useRef(0);
  const urls = useRef(new Set<string>());
  const isRecording = useRef(false);
  const wasSilentTold = useRef(false);

  /** Every video that is here, for a screen that goes without passing them on. */
  const videos = useRef(new Set<PhoneVideo>());

  const addMedia = useCallback((media: Media, galleryId?: string) => {
    const isVideo = isPhoneVideo(media);
    const url = isVideo ? urlOfVideo(media) : URL.createObjectURL(media);
    if (isVideo) videos.current.add(media);
    else urls.current.add(url);
    const id = nextId.current++;
    setTaken((now) => [...now, { id, media, url, isVideo: isVideo || media.type.startsWith("video/"), galleryId }]);
  }, []);

  const add = useCallback(async (shot: NativeShot) => {
    if (shot.durationMs !== undefined) {
      // It stays on the phone: the editor has to work on it there.
      const video: PhoneVideo = { path: shot.path, name: nameOfShot(shot.mimeType, new Date()), size: shot.size, mimeType: shot.mimeType, from: "camera" };
      return isMounted.current ? addMedia(video) : discardVideo(video);
    }
    try {
      const file = await readShot(shot);
      if (isMounted.current) addMedia(file);
    } catch (err) {
      console.error("[shotCamera] a shot could not be read:", err);
      if (isMounted.current) addToast("error", t("shotFailed"));
    }
  }, [addMedia, addToast, t]);

  useEffect(() => {
    isMounted.current = true;
    const known = urls.current, left = videos.current;
    return () => {
      isMounted.current = false;
      for (const url of known) URL.revokeObjectURL(url);
      known.clear();
      discardVideos([...left]);
      left.clear();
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
      return ShotCamera.open({ front: front.current, flash: flashNow.current, box: boxOf(picture) });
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
    if (inCall && isRecording.current) void ShotCamera.stop().catch(() => {});
  }, [inCall]);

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
    if (request.photosOnly) return take();
    if (inCall) return addToast("info", t("shotPhotosOnly"));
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
      // The editor makes it fit, so a small limit does not have to end it early.
      await ShotCamera.record({ maxBytes: hasVideoEdit() ? Math.max(request.maxBytes, MAX_FILE_SIZE) : request.maxBytes });
      // What asked it to stop before it ran was not heard.
      if (!isHeld() || isInCall() || useShotCameraStore.getState().isWithdrawn) stop();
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
    flashNow.current = next;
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

  function drop(which: (shot: Taken) => boolean) {
    for (const { media } of taken.filter(which)) if (isPhoneVideo(media) && videos.current.delete(media)) discardVideo(media);
    setTaken((now) => now.filter((shot) => !which(shot)));
  }

  /** Everything here, for whoever goes on with it. */
  function passOn(): Media[] {
    videos.current.clear();
    return taken.map((shot) => shot.media);
  }

  function retry() {
    setTrouble(null);
    setLens(null);
    setAttempt((n) => n + 1);
  }

  return {
    lens, trouble, flash, zoom, tilt, taken, isTaking, recordedMs, inCall, isFull, canShoot,
    take, record, stop, turn, nextFlash, zoomTo, focus, addMedia, passOn, retry,
    remove: (id: number) => drop((shot) => shot.id === id),
    removeFromGallery: (galleryId: string) => drop((shot) => shot.galleryId === galleryId),
    openSettings: () => void ShotCamera.openSettings().catch(() => {}),
  };
}
