import { describe, expect, it } from "vitest";
import { createHelperSlot } from "./helperSlot";

/** Helpers that leave only when told to, so a test can act while a start waits for one. */
function setup() {
  const ending: string[] = [];
  const leave = new Map<string, () => void>();
  const slot = createHelperSlot<string>((helper) => {
    ending.push(helper);
    return new Promise((resolve) => leave.set(helper, resolve));
  });
  return { slot, ending, leave: (helper: string) => leave.get(helper)?.() };
}

describe("createHelperSlot", () => {
  it("should overtake a start still waiting for the previous helper when a stop arrives", async () => {
    const { slot, leave } = setup();
    (await slot.begin()).hold("first");
    const second = slot.begin();

    await slot.stop();
    leave("first");

    expect((await second).isCurrent()).toBe(false);
  });

  it("should let the latest start win when two overlap", async () => {
    const { slot, leave } = setup();
    (await slot.begin()).hold("first");
    const second = slot.begin();
    const third = await slot.begin();
    third.hold("third");
    leave("first");

    expect((await second).isCurrent()).toBe(false);
    expect(third.isCurrent()).toBe(true);
    expect(slot.isLive()).toBe(true);
  });

  it("should wait for the previous helper to leave before a start goes on", async () => {
    const { slot, ending, leave } = setup();
    const first = await slot.begin();
    first.hold("first");
    let begun = false;
    const second = slot.begin().then((turn) => {
      begun = true;
      return turn;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(ending).toEqual(["first"]);
    expect(begun).toBe(false);
    leave("first");
    expect((await second).isCurrent()).toBe(true);
    expect(first.isCurrent()).toBe(false);
  });

  it("should end the live helper once on a stop", async () => {
    const { slot, ending, leave } = setup();
    (await slot.begin()).hold("first");
    const stopped = slot.stop();
    leave("first");
    await stopped;
    await slot.stop();

    expect(ending).toEqual(["first"]);
    expect(slot.isLive()).toBe(false);
  });

  it("should stay current after its helper left on its own, so its exit can be announced", async () => {
    const { slot } = setup();
    const turn = await slot.begin();
    turn.hold("first");
    turn.release();

    expect(slot.isLive()).toBe(false);
    expect(turn.isCurrent()).toBe(true);
  });

  it("should keep the live helper when an overtaken one leaves", async () => {
    const { slot, ending, leave } = setup();
    const first = await slot.begin();
    first.hold("first");
    const second = slot.begin();
    leave("first");
    (await second).hold("second");
    first.release();

    expect(slot.isLive()).toBe(true);
    void slot.stop();
    expect(ending).toEqual(["first", "second"]);
  });
});
