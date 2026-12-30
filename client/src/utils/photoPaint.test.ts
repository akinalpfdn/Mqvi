import { describe, expect, it, vi } from "vitest";
import { cropView, quarterTurn, untouched, type Edit, type Label, type Stamp } from "./photoEdit";
import { layOut, paintPhoto, readableOn, wrapLines } from "./photoPaint";
import { finishPhoto, withoutMetadata } from "./photoFile";

const size = { width: 400, height: 300 };

/** Notes what is drawn, in order, and where its middle lands on the canvas. */
function board() {
  const drawn: string[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const mul = (n: number[]) => {
    const [a, b, c, d, e, f] = m, [A, B, C, D, E, F] = n;
    m = [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
  };
  const at = (x: number, y: number) => `${Math.round(m[0] * x + m[2] * y + m[4])},${Math.round(m[1] * x + m[3] * y + m[5])}`;
  const ctx = {
    canvas: { width: 400, height: 300 }, globalAlpha: 1, globalCompositeOperation: "source-over", fillStyle: "", strokeStyle: "",
    setTransform: (...n: number[]) => { m = n; }, clearRect: () => {}, save: () => stack.push(m), restore: () => { m = stack.pop()!; },
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]), scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    rotate: (r: number) => mul([Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]),
    drawImage: (what: { name?: string }, x = 0, y = 0, w = 0, h = 0) => drawn.push(`${what.name ?? "sheet"}@${at(x, y)}>${at(x + w, y + h)}`),
    stroke: vi.fn(function (this: void) { drawn.push(`line ${ctx.strokeStyle} ${ctx.globalAlpha} ${ctx.globalCompositeOperation}`); }),
    beginPath: () => {}, moveTo: () => {}, arcTo: () => {}, closePath: () => {}, fill: () => drawn.push(`plate ${ctx.fillStyle} ${ctx.globalAlpha}`),
    fillText: (text: string) => drawn.push(`"${text}" ${ctx.fillStyle}`),
  };
  return { drawn, ctx: ctx as unknown as CanvasRenderingContext2D };
}
vi.stubGlobal("Path2D", class {});

const photo = { name: "photo" } as unknown as CanvasImageSource;
const stamp: Stamp = { kind: "stamp", id: 1, x: 200, y: 150, scale: 2, turn: 0, width: 40, height: 20, picture: { name: "stamp" } as unknown as CanvasImageSource };
const label: Label = { kind: "text", id: 2, x: 200, y: 150, scale: 1, turn: 0, text: "Hey", color: "#ffee00", backdrop: "solid", align: "center", size: 20, wrap: 300 };
const line = (tool: "pen" | "marker" | "eraser", color: string) => ({ tool, color, width: 5, points: [{ x: 1, y: 1 }] });

describe("painting", () => {
  it("should put drawings on the photo, and stickers and text on both", () => {
    const { drawn, ctx } = board();
    const edit: Edit = { ...untouched(size), strokes: [line("pen", "red"), line("marker", "blue")], items: [stamp, label] };
    paintPhoto(ctx, photo, size, edit, cropView(edit.look, size, 1), () => { throw new Error("no sheet needed"); });
    expect(drawn).toEqual([
      "photo@0,0>400,300", "line red 1 source-over", "line blue 0.45 source-over",
      "stamp@160,130>240,170", "plate #ffee00 1", '"Hey" #000000',
    ]);
  });

  it("should rub out on a sheet of its own, never the photo", () => {
    const { drawn, ctx } = board();
    const sheet = board();
    const edit: Edit = { ...untouched(size), strokes: [line("pen", "red"), line("eraser", "red"), line("pen", "green")] };
    const canvas = { getContext: () => sheet.ctx, width: 0, height: 0 } as unknown as HTMLCanvasElement;
    paintPhoto(ctx, photo, size, edit, cropView(edit.look, size, 1), () => canvas);
    expect(drawn).toEqual(["photo@0,0>400,300", "sheet@0,0>0,0"]);
    expect(sheet.drawn).toEqual(["line red 1 source-over", "line red 1 destination-out", "line green 1 source-over"]);
    expect([canvas.width, canvas.height]).toEqual([400, 300]);
  });

  it("should mirror the photo alone and turn everything together", () => {
    const { drawn, ctx } = board();
    const edit: Edit = { ...untouched(size), items: [stamp] };
    edit.look = { ...edit.look, mirrored: true };
    paintPhoto(ctx, photo, size, edit, cropView(edit.look, size, 1), () => { throw new Error(); });
    expect(drawn).toEqual(["photo@400,0>0,300", "stamp@160,130>240,170"]);
    drawn.length = 0;
    const turned = { ...edit, look: quarterTurn(untouched(size).look) };
    paintPhoto(ctx, photo, size, turned, cropView(turned.look, size, 1), () => { throw new Error(); });
    expect(drawn).toEqual(["photo@300,0>0,400", "stamp@170,160>130,240"]);
  });
});

describe("text", () => {
  const each = (part: string) => part.length;
  it("should break at words, inside a word that is too long, and where the user did", () => {
    expect(wrapLines("bir iki üç", 7, each)).toEqual(["bir iki", "üç"]);
    expect(wrapLines("uzunkelime", 4, each)).toEqual(["uzun", "keli", "me"]);
    expect(wrapLines("a\n\nb", 9, each)).toEqual(["a", "", "b"]);
  });
  it("should make room for its lines", () => {
    expect(layOut({ ...label, text: "a\nb" }).height).toBeGreaterThan(layOut(label).height);
    expect([readableOn("#ffffff"), readableOn("#101010")]).toEqual(["#000000", "#ffffff"]);
  });
});

describe("what a camera writes into a photo", () => {
  const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
  // Two scans with a table between them, as a progressive one has; the table's bytes look like an end.
  const picture = [0xff, 0xda, 0, 4, 1, 2, 9, 0xff, 0, 0xff, 0xd3, 9, 0xff, 0xc4, 0, 5, 0xff, 0xd9, 7, 0xff, 0xda, 0, 4, 1, 2, 8, 0xff, 0xd9];
  // Exif, big-endian, one entry: orientation 6. Then a place that must not go out.
  const exif = [...text("Exif"), 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0, ...text("GPS 41.0082N")];
  const read = (blob: Blob | null) => new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String.fromCharCode(...new Uint8Array(reader.result as ArrayBuffer)));
    reader.readAsArrayBuffer(blob!);
  });

  it("should be taken out, but for which way up it is", async () => {
    const jpeg = [0xff, 0xd8, ...segment(0xe0, text("JFIF")), ...segment(0xe1, exif), ...segment(0xe1, text("http://ns.adobe.com/xap")),
      ...segment(0xe2, text("ICC_PROFILE")), ...segment(0xe2, text("MPF")), ...segment(0xed, text("Photoshop")), ...segment(0xfe, text("comment")), ...picture,
      // The second picture of a phone's photo.
      0xff, 0xd8, ...segment(0xe1, text("Exif second GPS")), ...picture];
    const out = await read(withoutMetadata(new Uint8Array(jpeg)));
    for (const gone of ["GPS", "adobe", "MPF", "Photoshop", "comment"]) expect(out).not.toContain(gone);
    expect(out.endsWith(String.fromCharCode(...picture))).toBe(true);
    for (const kept of ["JFIF", "ICC_PROFILE", "Exif", String.fromCharCode(...picture)]) expect(out).toContain(kept);
    const again = await read(withoutMetadata(new Uint8Array([...out].map((c) => c.charCodeAt(0)))));
    expect(again).toBe(out);
    expect(out.charCodeAt(out.indexOf("Exif") + 25)).toBe(6);
  });

  const tiff = (orientation: number) => exif.slice(6).map((byte, i) => (i === 19 ? orientation : byte));
  const u32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const chunk = (name: string, body: number[]) => [...u32(body.length), ...text(name), ...body, 1, 2, 3, 4];
  const png = (...more: number[][]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunk("IHDR", [1]), ...more.flat(), ...chunk("IDAT", [5, 6]), ...chunk("IEND", [])]);
  const le32 = (n: number) => u32(n).reverse();
  const part = (name: string, body: number[]) => [...text(name), ...le32(body.length), ...body, ...(body.length % 2 ? [0] : [])];
  function webp(flags: number, ...parts: number[][]) {
    const body = [...text("WEBP"), ...part("VP8X", [flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...parts.flat()];
    return new Uint8Array([...text("RIFF"), ...le32(body.length), ...body]);
  }

  it("should be taken out of a PNG", async () => {
    const out = withoutMetadata(png(chunk("iCCP", text("colours")), chunk("eXIf", tiff(1)), chunk("iTXt", text("xmp GPS")), chunk("tIME", [1])));
    expect(out?.type).toBe("image/png");
    expect(await read(out)).toBe(String.fromCharCode(...png(chunk("iCCP", text("colours")))));
  });

  it("should be taken out of a WebP, with the marks that say it is there", async () => {
    const out = withoutMetadata(webp(0x1c, part("VP8L", [7, 8, 9]), part("EXIF", tiff(1)), part("XMP ", text("GPS"))));
    expect(out?.type).toBe("image/webp");
    expect(await read(out)).toBe(String.fromCharCode(...webp(0x10, part("VP8L", [7, 8, 9]))));
  });

  it("should be drawn anew when it says which way up the picture is, but for one that moves", () => {
    expect(withoutMetadata(png(chunk("eXIf", tiff(6))))).toBeNull();
    expect(withoutMetadata(webp(0x08, part("VP8L", [7]), part("EXIF", tiff(6))))).toBeNull();
    expect(withoutMetadata(webp(0x0a, part("ANMF", [7]), part("EXIF", tiff(6))))).not.toBeNull();
  });

  it("should not trust a file that is cut off", () => {
    expect(withoutMetadata(png().slice(0, -6))).toBeNull();
    expect(withoutMetadata(webp(0, part("VP8L", [7, 8])).slice(0, -3))).toBeNull();
  });

  it("should leave alone what is no whole JPEG", () => {
    expect(withoutMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(withoutMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1]))).toBeNull();
    expect(withoutMetadata(new Uint8Array([0xff, 0xd8, ...segment(0xe0, text("JFIF"))]))).toBeNull();
  });
});

describe("the file", () => {
  it("should make a phone's own format one that everyone can open, and leave a GIF alone", async () => {
    vi.stubGlobal("createImageBitmap", async () => ({ width: 400, height: 300, close: () => {} }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => board().ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["made"], { type: "image/jpeg" })));
    const heic = new File(["x"], "IMG_1.heic", { type: "image/heic" });
    const made = await finishPhoto(heic, size, untouched(size), 1000);
    expect([made?.name, made?.type]).toEqual(["IMG_1.jpg", "image/jpeg"]);
    const gif = new File(["x"], "a.gif", { type: "image/gif" });
    expect(await finishPhoto(gif, size, untouched(size), 1000)).toBe(gif);
    vi.restoreAllMocks();
  });
});
