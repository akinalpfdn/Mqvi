/** iOS gives a canvas no more pixels than this. */
export const MOST_CANVAS_PIXELS = 16_000_000;

/** An element turns a photo upright by itself, and so does a canvas it is drawn on. */
async function drawn(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    const { naturalWidth: width, naturalHeight: height } = picture;
    const scale = Math.min(1, Math.sqrt(MOST_CANVAS_PIXELS / (width * height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A picture to draw with, the right way up. */
export async function openPicture(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    // Safari before 17 knows no such orientation. What cannot be opened at all fails here again.
    return createImageBitmap(await drawn(file));
  }
}
