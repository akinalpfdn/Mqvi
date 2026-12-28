import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import { mapWithConcurrency } from "../../utils/concurrency";
import { encodeSticker, readPicture } from "../../utils/stickerImage";
import type { StickerLibrary } from "../../types";

const CONCURRENCY = 3;
/** Refusals that meet every picture after this one too. */
const FINAL = new Set(["stickerPackFull", "stickerLimit", "stickerQuota", "stickerTooFast"]);

/** Adds pictures to a pack: a single one that needs work is framed by hand first, several are taken whole. */
export function useAddStickers(limits: StickerLibrary["limits"] | undefined) {
  const { t } = useTranslation("chat");
  const upload = useStickerStore((s) => s.upload);
  /** Pictures on their way, per pack. */
  const [adding, setAdding] = useState<Record<string, number>>({});
  const [framing, setFraming] = useState<{ packId: string; url: string } | null>(null);

  const count = (packId: string, change: number) =>
    setAdding((held) => ({ ...held, [packId]: (held[packId] ?? 0) + change }));

  async function send(packId: string, picture: Blob, isReady: boolean): Promise<string | null> {
    if (!limits) return "stickerFailed";
    try {
      const sticker = isReady ? picture : await encodeSticker(picture, limits);
      return sticker ? await upload(packId, sticker) : "stickerTooLarge";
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

  async function add(packId: string, files: File[]) {
    if (!limits || files.length === 0) return;
    count(packId, files.length);
    let stopped: string | null = null;
    const results = await mapWithConcurrency(files, CONCURRENCY, async (file) => {
      if (stopped) return stopped;
      const picture = await readPicture(file, limits).catch(() => ({ refused: "stickerInvalidImage" }));
      if ("refused" in picture) return picture.refused;
      if ("frame" in picture && files.length === 1) {
        setFraming({ packId, url: URL.createObjectURL(picture.frame) });
        return null;
      }
      const reason = "upload" in picture ? await send(packId, picture.upload, true) : await send(packId, picture.frame, false);
      if (reason && FINAL.has(reason)) stopped = reason;
      return reason;
    });
    count(packId, -files.length);
    report(results.filter((reason): reason is string => !!reason), files.length);
  }

  // Every way out of the crop window ends here, closing the editor included.
  const url = framing?.url;
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const stopFraming = useCallback(() => setFraming(null), []);

  async function addFramed(picture: Blob) {
    if (!framing) return;
    const { packId } = framing;
    stopFraming();
    count(packId, 1);
    const reason = await send(packId, picture, false);
    count(packId, -1);
    if (reason) report([reason], 1);
  }

  return { add, adding, framing, addFramed, stopFraming };
}
