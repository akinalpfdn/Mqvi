/**
 * WaveformTrimmer — Canvas-based audio waveform with draggable start/end handles.
 * Decodes audio via Web Audio API, renders amplitude bars, enforces max duration.
 */

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
type Props = {
  fileUrl: string;
  totalDurationMs: number;
  maxDurationMs: number;
  trimStart: number;
  trimEnd: number;
  onTrimChange: (start: number, end: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
};

const CANVAS_HEIGHT = 64;
const BAR_WIDTH = 2;
const BAR_GAP = 1;
const HANDLE_WIDTH = 8;

function WaveformTrimmer({
  fileUrl,
  totalDurationMs,
  maxDurationMs,
  trimStart,
  trimEnd,
  onTrimChange,
  isPlaying,
  onTogglePlay,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [decoded, setDecoded] = useState<{ url: string; data: Float32Array } | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const draggingRef = useRef<"start" | "end" | "region" | null>(null);
  const dragOffsetRef = useRef(0);

  // Decode once per file. Resizing only changes how the samples are grouped.
  useEffect(() => {
    const controller = new AbortController();
    const ctx = new AudioContext();
    fetch(fileUrl, { signal: controller.signal })
      .then((r) => r.arrayBuffer())
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audio) => {
        if (!controller.signal.aborted) setDecoded({ url: fileUrl, data: audio.getChannelData(0) });
      })
      .catch(() => {
        // Playback and trimming still work without a waveform.
      })
      .finally(() => ctx.close());
    return () => controller.abort();
  }, [fileUrl]);

  const peaks = useMemo(() => {
    if (!containerWidth || decoded?.url !== fileUrl) return [];
    const { data } = decoded;
    const count = Math.max(1, Math.floor(containerWidth / (BAR_WIDTH + BAR_GAP)));
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * data.length / count);
      const end = Math.floor((i + 1) * data.length / count);
      let sum = 0;
      for (let j = start; j < end; j++) sum += Math.abs(data[j]);
      values.push(sum / Math.max(1, end - start));
    }
    const max = Math.max(...values, 0.01);
    return values.map((value) => value / max);
  }, [decoded, fileUrl, containerWidth]);

  // Observe container resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const msToX = useCallback(
    (ms: number) => (ms / totalDurationMs) * containerWidth,
    [totalDurationMs, containerWidth]
  );
  const xToMs = useCallback(
    (x: number) => Math.round((x / containerWidth) * totalDurationMs),
    [totalDurationMs, containerWidth]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || containerWidth === 0) return;

    canvas.width = containerWidth;
    canvas.height = CANVAS_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (peaks.length === 0) return;

    const startX = msToX(trimStart);
    const endX = msToX(trimEnd);

    ctx.clearRect(0, 0, containerWidth, CANVAS_HEIGHT);

    const style = getComputedStyle(canvas);
    const accent = style.getPropertyValue("--primary").trim();
    const inactive = style.getPropertyValue("--b2").trim();
    const shade = style.getPropertyValue("--waveform-shade").trim();
    const handle = style.getPropertyValue("--t0").trim();

    // Draw bars
    const step = BAR_WIDTH + BAR_GAP;
    for (let i = 0; i < peaks.length; i++) {
      const x = i * step;
      const h = Math.max(2, peaks[i] * (CANVAS_HEIGHT - 8));
      const y = (CANVAS_HEIGHT - h) / 2;

      const inRegion = x >= startX && x <= endX;
      ctx.fillStyle = inRegion ? accent : inactive;
      ctx.fillRect(x, y, BAR_WIDTH, h);
    }

    // Dimmed regions outside trim
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, startX, CANVAS_HEIGHT);
    ctx.fillRect(endX, 0, containerWidth - endX, CANVAS_HEIGHT);

    for (const x of [startX, endX]) {
      ctx.fillStyle = handle;
      ctx.fillRect(x - HANDLE_WIDTH / 2, 0, HANDLE_WIDTH, CANVAS_HEIGHT);
      ctx.fillStyle = shade;
      ctx.fillRect(x - 1, 8, 1, CANVAS_HEIGHT - 16);
      ctx.fillRect(x + 1, 8, 1, CANVAS_HEIGHT - 16);
    }
  }, [peaks, containerWidth, trimStart, trimEnd, msToX]);

  const handlePointerDown = (e: React.PointerEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const x = e.clientX - rect.left;
    const startX = msToX(trimStart);
    const endX = msToX(trimEnd);

    // Handle hit zones shrink for narrow regions (e.g. a 7s clip of a 3-min
    // file) so the center stays grabbable for region-drag instead of being
    // fully covered by the two edge zones. Ambiguous/center clicks move the
    // whole region; only a click clearly on one edge drags that handle.
    const regionWidth = endX - startX;
    const handleZone = Math.min(10, Math.max(3, regionWidth / 4));
    const nearStart = Math.abs(x - startX) <= handleZone;
    const nearEnd = Math.abs(x - endX) <= handleZone;

    if (nearStart && !nearEnd) {
      draggingRef.current = "start";
    } else if (nearEnd && !nearStart) {
      draggingRef.current = "end";
    } else if (x >= startX - handleZone && x <= endX + handleZone) {
      draggingRef.current = "region";
      dragOffsetRef.current = x - startX;
    } else {
      return;
    }

    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const x = Math.max(0, Math.min(e.clientX - rect.left, containerWidth));
    const ms = xToMs(x);

    if (draggingRef.current === "start") {
      const newStart = Math.max(0, Math.min(ms, trimEnd - 200));
      // Enforce max duration
      if (trimEnd - newStart > maxDurationMs) {
        onTrimChange(trimEnd - maxDurationMs, trimEnd);
      } else {
        onTrimChange(newStart, trimEnd);
      }
    } else if (draggingRef.current === "end") {
      const newEnd = Math.min(totalDurationMs, Math.max(ms, trimStart + 200));
      if (newEnd - trimStart > maxDurationMs) {
        onTrimChange(trimStart, trimStart + maxDurationMs);
      } else {
        onTrimChange(trimStart, newEnd);
      }
    } else if (draggingRef.current === "region") {
      const regionLen = trimEnd - trimStart;
      let newStart = xToMs(x - dragOffsetRef.current);
      newStart = Math.max(0, Math.min(newStart, totalDurationMs - regionLen));
      onTrimChange(newStart, newStart + regionLen);
    }
  };

  const handlePointerUp = () => {
    draggingRef.current = null;
  };

  const fmt = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const trimmedMs = trimEnd - trimStart;

  return (
    <div className="wt-container">
      <div className="wt-top-row">
        <button className="wt-play-btn" onClick={onTogglePlay}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            {isPlaying ? (
              <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
            ) : (
              <path d="M8 5v14l11-7z" />
            )}
          </svg>
        </button>
        <span className="wt-time">{fmt(trimStart)}</span>
        <span className="wt-dash">—</span>
        <span className="wt-time">{fmt(trimEnd)}</span>
        <span className={`wt-dur${trimmedMs > maxDurationMs ? " error" : ""}`}>
          ({fmt(trimmedMs)})
        </span>
      </div>
      <div
        ref={containerRef}
        className="wt-canvas-wrap"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        <canvas ref={canvasRef} height={CANVAS_HEIGHT} />
      </div>
    </div>
  );
}

export default WaveformTrimmer;
