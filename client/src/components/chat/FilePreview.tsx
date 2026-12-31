/** FilePreview — Previews attached files, before sending and while they wait or go. Images show thumbnails. */
import { useLayoutEffect, useRef } from "react";

/** `waiting` for earlier messages, or `going` out: that is stopped by the upload's own button. */
export type FileState = "waiting" | "going" | undefined;

type FilePreviewProps = {
  files: File[];
  stateOf?: (index: number) => FileState;
  onRemove: (index: number) => void;
};

function FilePreview({ files, stateOf, onRemove }: FilePreviewProps) {
  const row = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<HTMLElement, { x: number; y: number }>());
  useLayoutEffect(() => {
    const before = positions.current;
    const next = new Map<HTMLElement, { x: number; y: number }>();
    positions.current = next;
    if (!row.current?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const items = Array.from(row.current.children).filter((n): n is HTMLElement => n instanceof HTMLElement);
    for (const el of items) next.set(el, { x: el.offsetLeft, y: el.offsetTop });
    const added = items.filter((el) => !before.has(el));
    const origin = next.get(added[0]);
    const animations: Animation[] = [];
    for (const [el, pos] of next) {
      const old = before.get(el);
      if (old && (old.x !== pos.x || old.y !== pos.y)) {
        animations.push(el.animate({ translate: [`${old.x - pos.x}px ${old.y - pos.y}px`, "0 0"] },
          { duration: 220, easing: "ease-out" }));
      } else if (!old && origin) {
        const i = added.indexOf(el);
        const angle = Math.max(-1, Math.min(1, i - (added.length - 1) / 2)) * 24;
        animations.push(el.animate([
          { transform: `translate(${origin.x - pos.x}px, ${origin.y - pos.y + 22}px) rotate(${angle}deg) scale(.56)`, opacity: 0 },
          { transform: "none", opacity: 1 },
        ], { duration: 320, delay: Math.min(i, 5) * 42, easing: "cubic-bezier(.2,.86,.32,1.15)", fill: "backwards" }));
      }
    }
    return () => animations.forEach((a) => a?.cancel());
  }, [files]);

  if (!files.length) return null;
  const counts = new Map<string, number>();
  return (
    <div ref={row} className="file-preview">
      {files.map((file, index) => {
        const id = JSON.stringify([file.name, file.size, file.lastModified, file.type]);
        const occurrence = counts.get(id) ?? 0;
        counts.set(id, occurrence + 1);
        return <FilePreviewItem key={id + occurrence} file={file} state={stateOf?.(index)} onRemove={() => onRemove(index)} />;
      })}
    </div>
  );
}

function FilePreviewItem({ file, state, onRemove }: { file: File; state: FileState; onRemove: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    if (!image.current) return;
    const url = URL.createObjectURL(file);
    image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="file-preview-item" data-state={state}>
      {state !== "going" && <button className="file-preview-remove" onClick={onRemove}>✕</button>}
      {file.type.startsWith("image/") ? <img ref={image} alt={file.name} /> : (
        <span className="file-preview-name">{file.name}</span>
      )}
    </div>
  );
}

export default FilePreview;
