import type { Rejection } from "../hooks/useFileRejectionNotice";
import { MAX_FILE_SIZE } from "./constants";

/** How large a file may go out. */
export type FileLimit = { maxBytes: number; /** The conversation's encryption is why. */ isEncrypted?: boolean };

/** Written anew, a GIF would stand still and an SVG would be no drawing any more. */
export const canShrink = (type: string) => type.startsWith("image/") && type !== "image/gif" && type !== "image/svg+xml";

/** How large a file may be that is picked for a place with `limit`. A photo that is worked on is written as small as it has to be. */
export const pickLimit = (type: string, limit: FileLimit, isWorkedOn: boolean): FileLimit =>
  (isWorkedOn && canShrink(type) ? { maxBytes: MAX_FILE_SIZE } : limit);

export type TooLarge = { name: string; limit: FileLimit };

/** What to say of files over their limits, which need not be the same. */
export const tooLargeNotices = (files: TooLarge[]): { files: TooLarge[]; rejection: Rejection }[] =>
  [...new Set(files.map((file) => file.limit.maxBytes))].map((maxBytes) => {
    const same = files.filter((file) => file.limit.maxBytes === maxBytes);
    return { files: same, rejection: { reason: same.some((file) => file.limit.isEncrypted) ? "e2eeSize" : "size", maxBytes } };
  });
