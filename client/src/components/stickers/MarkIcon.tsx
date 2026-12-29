/** In the corner of a sticker that can be marked: an empty ring, or a check. A cross for one that cannot be used. */
export default function MarkIcon({ kind }: { kind: "off" | "on" | "refused" }) {
  return (
    <svg className="sticker-mark" data-kind={kind} viewBox="0 0 24 24" aria-hidden="true">
      {kind !== "off" && <path d={kind === "on" ? "M5 13l4 4L19 7" : "M7 7l10 10M17 7L7 17"} />}
    </svg>
  );
}
