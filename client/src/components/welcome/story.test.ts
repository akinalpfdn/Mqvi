import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en/welcome.json";
import tr from "../../i18n/locales/tr/welcome.json";
import { desktopStory } from "./desktopStory";
import { phoneStory } from "./phoneStory";
import { LINES, OPENING } from "./story";

describe("the words of the stories", () => {
  it("should use every line in one of them", () => {
    expect([...new Set([...desktopStory.lines, ...phoneStory.lines])].sort()).toEqual(Object.keys(LINES).sort());
  });

  it("should exist for every line in both languages", () => {
    for (const texts of [en, tr]) {
      expect(Object.keys(texts.lines).sort()).toEqual(Object.keys(LINES).sort());
      expect(Object.values(texts.lines).every(Boolean)).toBe(true);
    }
  });
});

describe.each([["computer", desktopStory, "app"], ["phone", phoneStory, "phone"]] as const)("the story on a %s", (_, story, home) => {
  const { frames } = story;
  const last = frames[frames.length - 1];

  it("should say every line exactly once", () => {
    const said = [...last.lines, ...last.roomLines].map(({ id }) => id);
    expect(new Set(story.lines).size).toBe(story.lines.length);
    expect([...said].sort()).toEqual([...story.lines].sort());
  });

  it("should end on the other device with nothing half done", () => {
    expect(last).toMatchObject({ draft: null, spot: null, isPressed: false, isDragging: false, isFriendTyping: false, settings: null, isClosing: true });
    expect(last.layout).not.toBe(home);
    expect([...last.lines, ...last.roomLines].every(({ id, delivered }) => delivered || LINES[id] === "friend")).toBe(true);
  });

  it("should rest on the device in the visitor's hand with the friend's first line", () => {
    expect(story.pictureAt(story.rest).index).toBe(OPENING);
    expect(frames[OPENING]).toMatchObject({ layout: home, lines: [{ id: "arrived" }] });
  });

  it("should give every picture its own stretch of the page, in order", () => {
    frames.forEach((_frame, index) => expect(story.pictureAt(story.startOf(index))).toEqual({ index, share: 0 }));
    expect(story.pictureAt(story.end)).toEqual({ index: frames.length - 1, share: 1 });
    expect(story.pictureAt(-5)).toEqual({ index: 0, share: 0 });
  });

  it("should land on a picture of the chapter it was asked for", () => {
    for (const chapter of story.chapters) expect(story.chapterAt(story.pictureAt(story.landingOf(chapter)).index)).toBe(chapter);
  });
});
