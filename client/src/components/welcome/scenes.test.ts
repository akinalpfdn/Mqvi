import { describe, expect, it } from "vitest";
import { desktopStory } from "./desktopStory";
import { phoneStory } from "./phoneStory";
import { sceneAt, settledAt, type Scene } from "./scenes";
import { OPENING, type Frame, type StoryPlan } from "./story";

const first = ({ frames }: StoryPlan, shows: (frame: Frame) => boolean) => frames.findIndex(shows);
const frameAt = (plan: StoryPlan, index: number, scene: Scene) => plan.frames[sceneAt(plan, index, scene)!];

describe("sceneAt", () => {
  it("should go on to the picture in which the story does the same", () => {
    const joined = first(desktopStory, ({ inVoice }) => inVoice);
    expect(sceneAt(desktopStory, OPENING, "voice-channel")).toBe(joined);
    expect(desktopStory.frames[joined]).toMatchObject({ isPressed: false, tab: "voice" });
  });

  it("should go back to where the story did it when that is over", () => {
    const opened = first(desktopStory, ({ settings }) => !!settings);
    const inRoom = first(desktopStory, ({ isWatching }) => isWatching);
    expect(sceneAt(desktopStory, inRoom, "settings")).toBe(opened);
  });

  it("should do nothing when the screen is already open", () => {
    expect(sceneAt(desktopStory, OPENING, "chats")).toBeNull();
    expect(sceneAt(desktopStory, OPENING, "dm-tab")).toBeNull();
    expect(sceneAt(phoneStory, OPENING, "phone-chats")).toBeNull();
  });

  it("should do nothing when the story never opens it", () => {
    expect(sceneAt(desktopStory, first(desktopStory, ({ layout }) => layout === "phone"), "phone-settings")).toBeNull();
  });

  it("should return to the nearest list instead of the one at the end of the story", () => {
    const server = first(desktopStory, ({ phone }) => phone === "server");
    const back = sceneAt(desktopStory, server, "phone-server-back")!;
    expect(back).toBeLessThan(server);
    expect(desktopStory.frames[back]).toMatchObject({ phone: "servers", roomLines: [] });
  });

  it("should split the screen when the friend's tab is pressed in the voice room", () => {
    const watching = first(desktopStory, ({ isWatching }) => isWatching);
    expect(frameAt(desktopStory, watching, "dm-tab")).toMatchObject({ isSplit: true, isDragging: false });
  });

  it("should never lead to a half done press", () => {
    for (const plan of [desktopStory, phoneStory]) {
      for (const scene of ["servers", "watch", "phone-server", "phone-watch", "phone-chats", "phone-back"] as const) {
        plan.frames.forEach((_, index) => {
          const at = sceneAt(plan, index, scene);
          if (at !== null) expect(plan.frames[at].isPressed).toBe(false);
        });
      }
    }
  });
});

describe("settledAt", () => {
  it("should stay in the picture it belongs to", () => {
    desktopStory.frames.forEach((_, index) => expect(desktopStory.pictureAt(settledAt(desktopStory, index)).index).toBe(index));
  });
});
