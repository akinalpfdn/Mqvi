import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { mapWithConcurrency } from "../../utils/concurrency";
import { isLargeEnough, type Cut } from "../../utils/stickerCut";
import { encodeSticker, readPicture, type StillPicture } from "../../utils/stickerImage";
import type { StickerLibrary } from "../../types";
import { SAVED } from "./stickerPlaces";

const CONCURRENCY = 3;
/** Refusals that meet every picture after this one too. */
const FINAL = new Set(["stickerLimit", "stickerQuota", "stickerTooFast"]);

/** Saves pictures, and puts them into a pack if one is named: a single still one is cut by hand first, several are taken whole. */
export function useAddStickers(limits: StickerLibrary["limits"] | undefined) {
  const { t } = useTranslation("chat");
  const upload = useStickerStore((s) => s.upload);
  /** Pictures on their way, per place. */
  const [adding, setAdding] = useState<Record<string, number>>({});
  const [cutting, setCutting] = useState<{ packId: string | null; url: string; picture: StillPicture } | null>(null);

  const count = (packId: string | null, change: number) => {
    const place = packId ?? SAVED;
    setAdding((held) => ({ ...held, [place]: (held[place] ?? 0) + change }));
  };

  async function send(packId: string | null, picture: Blob | StillPicture, cut: Cut = { shape: "whole" }): Promise<string | null> {
    if (!limits) return "stickerFailed";
    if (!(picture instanceof Blob) && !isLargeEnough(cut, picture, limits)) return "stickerDimensions";
    try {
      const sticker = picture instanceof Blob ? picture : await encodeSticker(picture, limits, cut);
      return sticker ? await upload(sticker, packId) : "stickerTooLarge";
    } catch {
      return "stickerInvalidImage";
    }
  }

  function report(reasons: string[], total: number) {
    for (const reason of new Set(reasons)) {
      const failed = reasons.filter((r) => r === reason).length;
      useToastStore.getState().addToast("error",
        total === 1 ? t(reason) : t("stickersNotAdded", { count: failed, reason: t(reason) }));
    }
  }

  async function add(packId: string | null, files: File[]) {
    if (!limits || files.length === 0) return;
    count(packId, files.length);
    let stopped: string | null = null;
    const results = await mapWithConcurrency(files, CONCURRENCY, async (file) => {
      if (stopped) return stopped;
      const picture = await readPicture(file, limits).catch(() => ({ refused: "stickerInvalidImage" }));
      if ("refused" in picture) return picture.refused;
      if ("still" in picture && files.length === 1) {
        setCutting({ packId, picture, url: URL.createObjectURL(picture.still) });
        return null;
      }
      const reason = await send(packId, "still" in picture ? picture : picture.moving);
      if (reason && FINAL.has(reason)) stopped = reason;
      return reason;
    });
    count(packId, -files.length);
    report(results.filter((reason): reason is string => !!reason), files.length);
  }

  // Every way out of the cutting screen ends here, closing the editor included.
  const url = cutting?.url;
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const stopCutting = useCallback(() => setCutting(null), []);

  async function addCut(cut: Cut) {
    if (!cutting) return;
    const { packId, picture } = cutting;
    stopCutting();
    count(packId, 1);
    const reason = await send(packId, picture, cut);
    count(packId, -1);
    if (reason) report([reason], 1);
  }

  return { add, adding, cutting, addCut, stopCutting };
}
