import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { boxOf, readPhoneFormat, readShot, ShotCamera } from "../../native/shotCamera";
import { hasShotGallery, ShotGallery, type GalleryFailure, type GalleryFile } from "../../native/shotGallery";
import { discardVideos, type Media } from "../../native/videoEdit";
import type { ShotRequest } from "../../stores/shotCameraStore";
import { useToastStore } from "../../stores/toastStore";
import { MAX_FILE_SIZE } from "../../utils/constants";
import { pickLimit, tooLargeNotices } from "../../utils/fileLimits";

type Options = {
  /** The place the page keeps free for it. */
  place: HTMLElement | null;
  isLarge: boolean;
  /** Something of the page has to be seen where it lies. */
  isCovered: boolean;
  /** How many the camera took: they share the message's room with what is marked. */
  shots: number;
  /** Marks with the file still on the way. */
  arriving: string[];
  onArriving: (change: (now: string[]) => string[]) => void;
  onMedia: (media: Media, id: string) => void;
  onUnpicked: (id: string) => void;
  onLarge: (isLarge: boolean) => void;
};

/** The phone's gallery in the photo screen: what is marked there joins what was shot. */
export function useShotGallery(request: ShotRequest, { place, isLarge, isCovered, arriving, onArriving: setArriving, ...options }: Options) {
  const { t } = useTranslation("chat");
  const addToast = useToastStore((s) => s.addToast);
  const notifyRejected = useFileRejectionNotice();
  const [panel, setPanel] = useState<"unknown" | "none" | "row" | "growing">(() => (hasShotGallery() ? "unknown" : "none"));
  /** Every mark that stands: a file that comes for another one is not wanted. */
  const marks = useRef(new Set<string>());
  const { maxFiles, photosOnly = false } = request;

  const forget = useCallback((id: string) => {
    marks.current.delete(id);
    setArriving((now) => now.filter((one) => one !== id));
  }, [setArriving]);

  const drop = useCallback((id: string) => {
    forget(id);
    void ShotGallery.drop({ id }).catch(() => {});
  }, [forget]);

  const picking = useEffectEvent((id: string) => {
    if (options.shots + marks.current.size >= maxFiles) {
      addToast("info", t("shotFull"));
      return drop(id);
    }
    marks.current.add(id);
    setArriving((now) => [...now, id]);
  });
  const failed = useEffectEvent((id: string, reason: GalleryFailure) => {
    if (reason === "size") notifyRejected([{ name: t("photo") }], { reason: "size", maxBytes: MAX_FILE_SIZE });
    else addToast("error", t(reason === "storage" ? "shotNoRoom" : "attachPickFailed"));
    drop(id);
  });
  const picked = useEffectEvent(async (shot: GalleryFile) => {
    const { id, path, size, name, mimeType } = shot;
    const isVideo = mimeType.startsWith("video/");
    try {
      // Read in any case: that takes its file off the phone. A video stays there for the editor.
      const media: Media = isVideo ? { path, size, name, mimeType, from: "row" } : await readPhoneFormat(shot) ?? await readShot(shot);
      if (!marks.current.has(id)) return discardVideos([media]);
      const limit = pickLimit(mimeType, request, true);
      if (!isVideo && size > limit.maxBytes) {
        for (const { files, rejection } of tooLargeNotices([{ name, limit }])) notifyRejected(files, rejection);
        return drop(id);
      }
      setArriving((now) => now.filter((one) => one !== id));
      options.onMedia(media, id);
    } catch (err) {
      console.error("[shotGallery] a picked file could not be read:", err);
      if (marks.current.has(id)) failed(id, "unreadable");
    }
  });
  const unpicked = useEffectEvent((id: string) => {
    if (!marks.current.has(id)) return;
    forget(id);
    options.onUnpicked(id);
  });
  const gone = useEffectEvent(() => {
    for (const id of arriving) marks.current.delete(id);
    if (arriving.length) addToast("error", t("attachPickFailed"));
    setArriving(() => []);
    setPanel("none");
    options.onLarge(false);
  });
  const large = useEffectEvent((next: boolean) => options.onLarge(next));

  const isThere = panel !== "none";
  useEffect(() => {
    if (!place || !isThere) return;
    let disposed = false;
    const standing = marks.current;
    const handles = [
      ShotGallery.addListener("galleryPicking", ({ id }) => { if (!disposed) picking(id); }),
      ShotGallery.addListener("galleryPicked", (shot) => {
        if (!disposed) void picked(shot);
        else void ShotCamera.discard({ path: shot.path }).catch(() => {});
      }),
      ShotGallery.addListener("galleryFailed", ({ id, reason }) => { if (!disposed) failed(id, reason); }),
      ShotGallery.addListener("galleryUnpicked", ({ id }) => { if (!disposed) unpicked(id); }),
      ShotGallery.addListener("galleryPulled", () => { if (!disposed) large(true); }),
      ShotGallery.addListener("galleryDone", () => { if (!disposed) large(false); }),
      ShotGallery.addListener("galleryGone", () => { if (!disposed) gone(); }),
    ];
    void Promise.all(handles).then(async () => {
      if (disposed) return;
      const { shown, canGrow } = await ShotGallery.open({ box: boxOf(place), maxFiles, maxBytes: MAX_FILE_SIZE, photosOnly });
      if (!disposed) setPanel(!shown ? "none" : canGrow ? "growing" : "row");
    }).catch((err) => {
      console.error("[shotGallery] the gallery did not open:", err);
      if (!disposed) setPanel("none");
    });
    return () => {
      disposed = true;
      standing.clear();
      for (const handle of handles) void handle.then((h) => h.remove()).catch(() => {});
      void ShotGallery.close().catch(() => {});
    };
  }, [place, isThere, maxFiles, photosOnly]);

  const isOpen = panel === "row" || panel === "growing";
  useEffect(() => {
    if (!place || !isOpen) return;
    let last = "";
    const follow = () => {
      const box = boxOf(place);
      const key = Object.values(box).join();
      if (key === last || box.width < 1 || box.height < 1) return;
      last = key;
      void ShotGallery.place({ box, large: isLarge }).catch(() => {});
    };
    follow();
    // Its place moves too when something above or below it comes and goes.
    const resize = new ResizeObserver(follow);
    resize.observe(place);
    if (place.parentElement) for (const sibling of place.parentElement.children) resize.observe(sibling);
    const added = new MutationObserver(follow);
    if (place.parentElement) added.observe(place.parentElement, { childList: true });
    window.addEventListener("resize", follow);
    return () => {
      resize.disconnect();
      added.disconnect();
      window.removeEventListener("resize", follow);
    };
  }, [place, isOpen, isLarge]);

  useEffect(() => {
    if (isOpen) void ShotGallery.show({ shown: !isCovered }).catch(() => {});
  }, [isOpen, isCovered]);

  return { isThere, canGrow: panel === "growing", drop };
}
