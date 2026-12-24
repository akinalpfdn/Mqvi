import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en/welcome.json";
import tr from "../../i18n/locales/tr/welcome.json";
import { CHAPTERS, chapterAt, END, FRAMES, landingOf, LINES, OPENING, pictureAt, REST, startOf } from "./story";

const last = FRAMES[FRAMES.length - 1];

describe("the welcome story", () => {
  it("should say every line exactly once by the end", () => {
    const said = [...last.lines, ...last.roomLines].map(({ id }) => id);
    expect([...said].sort()).toEqual(Object.keys(LINES).sort());
  });

  it("should have words for every line in both languages", () => {
    for (const texts of [en, tr]) {
      expect(Object.keys(texts.lines).sort()).toEqual(Object.keys(LINES).sort());
      expect(Object.values(texts.lines).every(Boolean)).toBe(true);
    }
  });

  it("should end with nothing half done", () => {
    expect(last).toMatchObject({ draft: null, spot: null, isPressed: false, isDragging: false, isFriendTyping: false, settings: null, isClosing: true });
    expect([...last.lines, ...last.roomLines].every(({ id, delivered }) => delivered || LINES[id] === "friend")).toBe(true);
  });

  it("should rest on the whole app with the friend's first line", () => {
    expect(pictureAt(REST).index).toBe(OPENING);
    expect(FRAMES[OPENING]).toMatchObject({ layout: "app", lines: [{ id: "arrived" }] });
  });

  it("should give every picture its own stretch of the page, in order", () => {
    FRAMES.forEach((_, index) => expect(pictureAt(startOf(index))).toEqual({ index, share: 0 }));
    expect(pictureAt(END)).toEqual({ index: FRAMES.length - 1, share: 1 });
    expect(pictureAt(-5)).toEqual({ index: 0, share: 0 });
  });

  it("should land on a picture of the chapter it was asked for", () => {
    for (const chapter of CHAPTERS) expect(chapterAt(pictureAt(landingOf(chapter)).index)).toBe(chapter);
  });
});
