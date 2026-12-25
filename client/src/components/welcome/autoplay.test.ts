import { describe, expect, it } from "vitest";
import tr from "../../i18n/locales/tr/welcome.json";
import { timelineOf } from "./autoplay";
import { desktopStory } from "./desktopStory";
import { phoneStory } from "./phoneStory";
import type { StoryPlan } from "./story";

const LONG = 70;
const timeOf = (plan: StoryPlan, letters: number) => timelineOf(plan, () => "x".repeat(letters)).end;

describe.each([["computer", desktopStory], ["phone", phoneStory]] as const)("the story playing by itself on a %s", (_, plan) => {
  const timeline = timelineOf(plan, (id) => tr.lines[id]);

  it("should go from the first picture to the end without ever going back", () => {
    let last = timeline.positionAt(0);
    expect(last).toBe(0);
    for (let time = 0; time <= timeline.end; time += 50) {
      const position = timeline.positionAt(time);
      expect(position).toBeGreaterThanOrEqual(last);
      last = position;
    }
    expect(timeline.positionAt(timeline.end)).toBe(plan.end);
    expect(timeline.positionAt(timeline.end + 5000)).toBe(plan.end);
  });

  it("should go on from where the page is", () => {
    for (let position = plan.rest; position <= plan.end; position += 7) {
      expect(timeline.positionAt(timeline.timeAt(position))).toBeCloseTo(position, 6);
    }
  });

  it("should stand still on a new line for longer when it has more to read", () => {
    const index = plan.frames.findIndex(({ lines }) => lines.length === 3);
    const standing = (letters: number) => {
      const { timeAt, positionAt } = timelineOf(plan, () => "x".repeat(letters));
      const from = timeAt(plan.startOf(index));
      let still = 0;
      for (let time = from; positionAt(time) < plan.startOf(index + 1); time += 10) if (positionAt(time) === positionAt(time + 10)) still += 10;
      return still;
    };
    expect(standing(LONG)).toBeGreaterThan(standing(5) + 1500);
    expect(timeOf(plan, LONG)).toBeGreaterThan(timeOf(plan, 5));
  });
});
