import { describe, expect, it } from "vitest";
import {
  apply, begin, commit, cropOfRatio, cropView, fitCrop, invert, isInside, isUntouched, itemAt, layersOf, mirror, moveCrop, pinchItem,
  quarterTurn, redo, resizeCrop, stampView, straighten, turnOf, undo, untouched, type Crop, type Edit, type Handle, type Item, type Look, type Stamp,
} from "./photoEdit";

const size = { width: 400, height: 300 };
const stamp = (over: Partial<Stamp> = {}): Stamp =>
  ({ kind: "stamp", id: 1, x: 100, y: 100, scale: 1, turn: 0, width: 40, height: 20, picture: {} as CanvasImageSource, ...over });
const none = () => ({ width: 0, height: 0 });
const near = (p: { x: number; y: number }, x: number, y: number) => {
  expect(p.x).toBeCloseTo(x, 4);
  expect(p.y).toBeCloseTo(y, 4);
};
/** Where a point of the picture is seen, in the crop at its own size. */
const seen = (look: Look, x: number, y: number) => apply(cropView(look, size, 1), { x, y });

describe("the view", () => {
  it("should show an untouched picture as it is", () => {
    near(seen(untouched(size).look, 0, 0), 0, 0);
    near(seen(untouched(size).look, 400, 300), 400, 300);
  });

  it("should turn clockwise by quarters and come round", () => {
    let look = quarterTurn(untouched(size).look);
    expect([look.crop.width, look.crop.height]).toEqual([300, 400]);
    // The top left corner goes to the top right.
    near(seen(look, 0, 0), 300, 0);
    near(seen(look, 400, 0), 300, 400);
    for (let i = 0; i < 3; i++) look = quarterTurn(look);
    expect(look).toEqual({ ...untouched(size).look, crop: { x: expect.closeTo(0), y: expect.closeTo(0), width: 400, height: 300 } });
  });

  it("should find its way back from the screen", () => {
    const look = straighten(quarterTurn(untouched(size).look), 13, size);
    const view = cropView(look, size, 2.5);
    near(apply(invert(view), apply(view, { x: 77, y: 210 })), 77, 210);
  });

  it("should keep the same part of the picture in the crop when it is turned", () => {
    const look = { ...untouched(size).look, crop: { x: -100, y: -50, width: 80, height: 60 } };
    near(seen(look, 60, 70), 0, 0);
    const turned = quarterTurn(look);
    near(seen(turned, 60, 70), 60, 0);
    near(seen(turned, 100, 100), 30, 40);
  });
});

describe("the crop", () => {
  const corners = (c: Crop) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => ({ x: c.x + (sx * c.width) / 2, y: c.y + (sy * c.height) / 2 }));
  const inPicture = (c: Crop, turn: number) => corners(c).every((p) => {
    const cos = Math.cos(turn), sin = Math.sin(turn);
    const x = p.x * cos + p.y * sin, y = -p.x * sin + p.y * cos;
    return Math.abs(x) <= size.width / 2 + 0.01 && Math.abs(y) <= size.height / 2 + 0.01;
  });

  it("should never show anything beside the picture, whatever is pulled", () => {
    let state = 7;
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const handles: Handle[] = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
    for (let round = 0; round < 400; round++) {
      let look: Look = { ...untouched(size).look };
      for (let step = 0; step < 12; step++) {
        const by = { x: (random() - 0.5) * 300, y: (random() - 0.5) * 300 };
        const pick = random();
        if (pick < 0.2) look = quarterTurn(look);
        else if (pick < 0.45) look = straighten(look, (random() - 0.5) * 90, size);
        else if (pick < 0.7) look = { ...look, crop: moveCrop(look.crop, by, size, turnOf(look)) };
        else {
          const ratio = random() < 0.5 ? null : look.crop.width / look.crop.height;
          look = { ...look, crop: resizeCrop(look.crop, handles[Math.floor(random() * 8)], by, ratio, size, turnOf(look), 20) };
        }
        expect(inPicture(look.crop, turnOf(look)), `round ${round} step ${step}`).toBe(true);
        expect(isInside(look.crop, size, turnOf(look))).toBe(true);
        expect(Math.min(look.crop.width, look.crop.height)).toBeGreaterThan(0);
      }
    }
  });

  it("should slide along an edge it is pushed against", () => {
    const crop = { x: 0, y: 0, width: 200, height: 300 };
    const moved = moveCrop(crop, { x: 30, y: 50 }, size, 0);
    expect(moved.x).toBeCloseTo(30);
    expect(moved.y).toBeCloseTo(0);
  });

  it("should hold the opposite corner and the shape while a corner is pulled", () => {
    const crop = { x: 0, y: 0, width: 200, height: 100 };
    const free = resizeCrop(crop, "se", { x: 40, y: 10 }, null, size, 0, 20);
    expect(free).toEqual({ x: 20, y: 5, width: 240, height: 110 });
    const kept = resizeCrop(crop, "nw", { x: -40, y: 0 }, 2, size, 0, 20);
    expect(kept.width / kept.height).toBeCloseTo(2);
    expect(kept.x + kept.width / 2).toBeCloseTo(100);
    expect(kept.y + kept.height / 2).toBeCloseTo(50);
    expect(resizeCrop(crop, "e", { x: -500, y: 0 }, null, size, 0, 20).width).toBe(20);
  });

  it("should take the largest part of a shape", () => {
    expect(cropOfRatio(1, untouched(size).look, size)).toMatchObject({ width: 300, height: 300 });
    expect(cropOfRatio(16 / 9, untouched(size).look, size)).toMatchObject({ width: 400, height: 225 });
    const turned = quarterTurn(untouched(size).look);
    expect(cropOfRatio(null, turned, size)).toMatchObject({ width: expect.closeTo(300), height: expect.closeTo(400) });
  });

  it("should shrink no more than a turn asks for", () => {
    const { crop } = straighten(untouched(size).look, 10, size);
    expect(crop.width / crop.height).toBeCloseTo(4 / 3);
    expect(isInside({ ...crop, width: crop.width * 1.01, height: crop.height * 1.01 }, size, (10 * Math.PI) / 180)).toBe(false);
    expect(fitCrop(crop, size, (10 * Math.PI) / 180)).toEqual({ ...crop, x: expect.closeTo(0), y: expect.closeTo(0) });
  });
});

describe("a mirror", () => {
  /** Where the picture's own content is seen: a mirrored picture is drawn the other way round first. */
  const content = (edit: Edit, x: number, y: number) => seen(edit.look, edit.look.mirrored ? size.width - x : x, y);

  it("should swap left and right as seen, also in a turned and cropped picture", () => {
    const look = straighten(quarterTurn({ ...untouched(size).look, crop: { x: 30, y: -20, width: 200, height: 120 } }), 8, size);
    const edit: Edit = { look, strokes: [{ tool: "pen", color: "red", width: 4, points: [{ x: 120, y: 90 }] }], items: [stamp({ x: 180, y: 140, turn: 0.4 })], clip: null };
    const after = mirror(edit, size);
    const flip = (p: { x: number; y: number }) => [look.crop.width - p.x, p.y] as const;
    near(content(after, 210, 95), ...flip(content(edit, 210, 95)));
    const dot = edit.strokes[0].points[0], dotAfter = after.strokes[0].points[0];
    near(seen(after.look, dotAfter.x, dotAfter.y), ...flip(seen(look, dot.x, dot.y)));
    near(seen(after.look, after.items[0].x, after.items[0].y), ...flip(seen(look, 180, 140)));
    // Leaning right it leans left now, and its letters are not turned over.
    expect(Math.sin(after.items[0].turn + turnOf(after.look))).toBeCloseTo(-Math.sin(0.4 + turnOf(look)));
    expect(isInside(after.look.crop, size, turnOf(after.look))).toBe(true);
  });

  it("should keep what was cut off a video, and its silence", () => {
    const clip = { startMs: 1000, endMs: 3000, isMuted: true };
    expect(mirror({ ...untouched(size), clip }, size).clip).toEqual(clip);
  });

  it("should undo itself", () => {
    const edit: Edit = { look: quarterTurn(untouched(size).look), strokes: [], items: [stamp({ turn: 1 })], clip: null };
    const twice = mirror(mirror(edit, size), size);
    expect(twice.look.mirrored).toBe(false);
    expect(twice.items[0].x).toBeCloseTo(100);
    expect(Math.cos(twice.items[0].turn - 1)).toBeCloseTo(1);
    near(content(twice, 10, 20), ...(Object.values(content(edit, 10, 20)) as [number, number]));
  });
});

describe("items", () => {
  it("should be found under the finger, the topmost first, also when turned", () => {
    const under = stamp({ id: 1 }), over = stamp({ id: 2, turn: Math.PI / 2 });
    expect(itemAt([under, over], { x: 100, y: 118 }, 0, none)?.id).toBe(2);
    expect(itemAt([under, over], { x: 118, y: 100 }, 0, none)?.id).toBe(1);
    expect(itemAt([under, over], { x: 118, y: 118 }, 0, none)).toBeNull();
    expect(itemAt([under], { x: 130, y: 100 }, 12, none)?.id).toBe(1);
  });

  it("should stay under the two fingers that turn and grow them", () => {
    const from: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 90, y: 100 }, { x: 110, y: 100 }];
    const pinched = pinchItem(stamp(), from, [{ x: 200, y: 80 }, { x: 200, y: 120 }], { least: 0.1, most: 10 });
    expect(pinched).toMatchObject({ scale: 2, x: 200, y: 100 });
    expect(pinched.turn).toBeCloseTo(Math.PI / 2);
    expect(pinchItem(stamp(), from, [{ x: 0, y: 0 }, { x: 4000, y: 0 }], { least: 0.1, most: 10 }).scale).toBe(10);
  });
});

describe("undo", () => {
  it("should go back and forth, and forget what a new step replaces", () => {
    const [a, b, c] = [1, 2, 3].map((id) => ({ ...untouched(size), items: [stamp({ id })] }));
    let history = commit(commit(begin(a), b), c);
    history = undo(undo(history));
    expect(history.now).toBe(a);
    expect(undo(history)).toEqual(history);
    history = redo(history);
    expect(history.now).toBe(b);
    history = commit(history, a);
    expect(redo(history).now).toBe(a);
    expect(commit(history, history.now)).toBe(history);
  });

  it("should know a picture nobody touched", () => {
    expect(isUntouched(untouched(size), size)).toBe(true);
    expect(isUntouched({ ...untouched(size), items: [stamp()] }, size)).toBe(false);
    expect(isUntouched({ ...untouched(size), look: quarterTurn(untouched(size).look) }, size)).toBe(false);
  });
});

describe("layers of a video", () => {
  const stamp = (id: number, moving?: Blob): Item => ({ kind: "stamp", id, x: 100, y: 50, scale: 2, turn: Math.PI / 2, width: 20, height: 10, picture: {} as CanvasImageSource, moving });
  const text: Item = { kind: "text", id: 9, x: 0, y: 0, scale: 1, turn: 0, text: "Hi", color: "#ffffff", backdrop: "none", align: "center", size: 10, wrap: 100 };
  const size = { width: 400, height: 300 };
  const line = { tool: "pen" as const, color: "red", width: 2, points: [{ x: 1, y: 1 }] };
  const shape = (edit: Edit) => layersOf(edit).map((layer) => ("moving" in layer ? `moving ${layer.moving.id}` : `${layer.still.strokes.length} lines, ${layer.still.items.map((i) => i.id)}`));

  it("should keep the order, with one picture for what stands still between two that move", () => {
    const gif = new Blob(["x"]);
    const edit = { ...untouched(size), strokes: [line], items: [stamp(1), stamp(2, gif), text, stamp(3), stamp(4, gif)] };
    expect(shape(edit)).toEqual(["1 lines, 1", "moving 2", "0 lines, 9,3", "moving 4"]);
    expect(shape(untouched(size))).toEqual([]);
    expect(shape({ ...untouched(size), items: [stamp(2, gif)] })).toEqual(["moving 2"]);
  });

  it("should place a sticker by its corners as the painter does", () => {
    const at = stampView(stamp(1) as Stamp, [1, 0, 0, 1, 0, 0]);
    const near = (value: number): number => expect.closeTo(value, 5);
    // Twice as large and a quarter clockwise around its middle.
    expect(apply(at, { x: 0, y: 0 })).toEqual({ x: near(110), y: near(30) });
    expect(apply(at, { x: 20, y: 10 })).toEqual({ x: near(90), y: near(70) });
  });

  it("should count a shortened or muted video as touched", () => {
    expect(isUntouched({ ...untouched(size), clip: { startMs: 0, endMs: 10, isMuted: true } }, size)).toBe(false);
  });
});
