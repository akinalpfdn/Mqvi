import { reducedMotion } from "../layout/useNavigationMotion";

function mediaSurface(tile: HTMLElement) {
  return tile.querySelector<HTMLElement>(".voice-camera-button") ?? tile;
}

/** The share uses object-fit: contain. Leave the letterbox behind on pickup. */
export function mediaBounds(node: HTMLElement, box = node.getBoundingClientRect()) {
  const video = node.matches("[data-share-id]") && node.querySelector("video");
  if (!video || !video.videoWidth || !video.videoHeight) return box;
  const ratio = video.videoWidth / video.videoHeight;
  const width = Math.min(box.width, box.height * ratio);
  const height = Math.min(box.height, box.width / ratio);
  return new DOMRect(box.left + (box.width - width) / 2, box.top + (box.height - height) / 2, width, height);
}

/** One bounded draw per pickup. Native overlays and unpublished frames have no DOM pixels. */
function snapshot(node: HTMLElement, width: number, height: number) {
  const video = node.querySelector("video");
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
  const canvas = document.createElement("canvas");
  const density = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  try {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  } catch {
    // A publication can end between the readiness check and the draw.
    return;
  }
  if (video.classList.contains("local")) canvas.classList.add("local");
  return canvas;
}

/** Keep the renderer and its native clip stationary. Only this disposable card moves. */
export function liftMedia(tile: HTMLElement, x: number, y: number) {
  const surface = mediaSurface(tile);
  const origin = mediaBounds(surface);
  const width = Math.max(1, origin.width);
  const height = Math.max(1, origin.height);
  const scale = Math.min(280 / width, 180 / height, 2.5, Math.max(.84, 160 / Math.max(width, height)));
  const frame = snapshot(surface, width * scale, height * scale);
  const preview = document.createElement("div");
  preview.className = "media-drag-preview";
  preview.setAttribute("aria-hidden", "true");
  if (frame) {
    preview.style.width = width * scale + "px";
    preview.style.height = height * scale + "px";
    preview.append(frame);
  }
  const label = document.createElement("div");
  label.className = "media-drag-label";
  label.dir = "auto";
  label.textContent = tile.dataset.mediaName ?? "";
  preview.append(label);
  document.body.append(preview);

  const reduce = reducedMotion();
  let left = x;
  let top = y;
  function move(nextX: number, nextY: number) {
    left = nextX;
    top = nextY;
    preview.style.translate = `calc(${left}px - 50%) calc(${top}px - 50%)`;
  }
  move(x, y);

  // Keep the translation independent of the scale animation while the pointer moves.
  const transform = (box: DOMRect, zoom = 1) => {
    const dx = box.left + box.width / 2 - left;
    const dy = box.top + box.height / 2 - top;
    const fit = Math.min(box.width / width, box.height / height) / scale;
    return `translate3d(${dx}px,${dy}px,0) scale(${fit * zoom})`;
  };
  let motion = !reduce && frame ? preview.animate?.([
    { transform: transform(origin) }, { transform: "none" },
  ], { duration: 220, easing: "cubic-bezier(.2,.8,.28,1)" }) : undefined;

  function dispose() {
    if (motion) {
      motion.onfinish = motion.oncancel = null;
      motion.cancel();
      motion = undefined;
    }
    preview.remove();
    if (frame) frame.width = 0;
  }

  function land(pop: boolean) {
    if (!frame || reduce || !surface.isConnected || !preview.animate) return dispose();
    const destination = mediaBounds(surface);
    if (!destination.width || !destination.height) return dispose();
    const start = getComputedStyle(preview).transform;
    motion?.cancel();
    label.remove();
    const frames: Keyframe[] = [{ transform: start, easing: "cubic-bezier(.2,.72,.22,1)" }];
    if (pop) frames.push(
      { transform: transform(destination, 1.035), offset: .68, easing: "ease-in-out" },
      { transform: transform(destination, .992), offset: .86, easing: "ease-out" },
    );
    frames.push({ transform: transform(destination), opacity: 0 });
    motion = preview.animate(frames, pop ? 380 : 260);
    motion.onfinish = motion.oncancel = dispose;
    return dispose;
  }

  return { move, land, dispose };
}
