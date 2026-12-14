async function encodePng(source: HTMLImageElement | ImageBitmap, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(source, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("PNG encoding failed");
    return png;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function preparePng(src: string, mime: string, image: HTMLImageElement | null, signal: AbortSignal) {
  // Use the full-resolution viewer image, independent of zoom and CSS sizing.
  if (mime !== "image/png" && image?.complete && image.naturalWidth && image.naturalHeight &&
      (image.crossOrigin === "anonymous" || new URL(image.src).origin === location.origin || image.src.startsWith("data:"))) {
    return encodePng(image, image.naturalWidth, image.naturalHeight);
  }

  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error("Image unavailable");
  const blob = await response.blob();
  signal.throwIfAborted();
  if (blob.type === "image/png" && !window.electronAPI?.writeClipboardImage) return blob;

  const bitmap = await createImageBitmap(blob);
  try {
    signal.throwIfAborted();
    return await encodePng(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export async function copyImageToClipboard(
  src: string, mime: string, image: HTMLImageElement | null, signal: AbortSignal,
) {
  // Electron uses native IPC because the sandboxed renderer may silently drop image writes.
  if (window.electronAPI?.writeClipboardImage) {
    const png = await preparePng(src, mime, null, signal);
    const bytes = new Uint8Array(await png.arrayBuffer());
    signal.throwIfAborted();
    await window.electronAPI.writeClipboardImage(bytes);
    return;
  }

  // Start the clipboard request during the tap, even when encoding is asynchronous.
  const png = preparePng(src, mime, image, signal).then((blob) => {
    signal.throwIfAborted();
    return blob;
  });
  // Observe both failures, including permission denial before the browser reads the data.
  const write = async () => navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  await Promise.all([png, write()]);
}
