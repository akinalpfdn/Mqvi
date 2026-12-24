import { describe, expect, it, vi } from "vitest";
import { withKeysReplaced, withRatchetLock } from "./keyReplacement";
import { withSessionLock } from "./sessionLock";

vi.mock("./keyStorage", () => ({ getMetadata: vi.fn() }));

function held(events: string[], name: string) {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { release, run: async () => { events.push(`${name}:enter`); await wait; events.push(`${name}:exit`); } };
}
const turn = () => new Promise(resolve => setTimeout(resolve, 0));

describe("withKeysReplaced", () => {
  it("should let started and queued operations finish first and hold later ones back", async () => {
    const events: string[] = [];
    const first = held(events, "first"), replace = held(events, "replace");
    const work = [
      withRatchetLock("k", first.run),
      withRatchetLock("k", async () => { events.push("queued"); }),
      withKeysReplaced(replace.run),
      withRatchetLock("k", async () => { events.push("later"); }),
      withRatchetLock("other", async () => { events.push("later, other key"); }),
    ];
    await turn();
    expect(events).toEqual(["first:enter"]);
    first.release();
    await turn();
    expect(events.slice(1)).toEqual(["first:exit", "queued", "replace:enter"]);
    replace.release();
    await Promise.all(work);
    expect(events.slice(4)).toEqual(["replace:exit", "later", "later, other key"]);
  });

  it("should run overlapping replacements one after another", async () => {
    const events: string[] = [];
    const one = held(events, "one"), two = held(events, "two");
    const work = [withKeysReplaced(one.run), withKeysReplaced(two.run)];
    const between = withRatchetLock("k", async () => { events.push("ratchet"); });
    two.release();
    await turn();
    expect(events).toEqual(["one:enter"]);
    one.release();
    await Promise.all([...work, between]);
    expect(events).toEqual(["one:enter", "one:exit", "two:enter", "two:exit", "ratchet"]);
  });

  it("should release everyone when a replacement or an operation fails", async () => {
    const operation = withRatchetLock("k", async () => { throw new Error("operation"); });
    const replacement = withKeysReplaced(async () => { throw new Error("replacement"); });
    const later = withRatchetLock("k", async () => "ran");
    await expect(operation).rejects.toThrow("operation");
    await expect(replacement).rejects.toThrow("replacement");
    await expect(later).resolves.toBe("ran");
    await expect(withRatchetLock("k", async () => "again")).resolves.toBe("again");
  });

  it("should not wait for a conversation lock whose holder is about to use the ratchet", async () => {
    const page = withSessionLock("dm-history:d", async () => {
      await turn();
      return withRatchetLock("k", async () => "read");
    });
    await expect(withKeysReplaced(async () => "replaced")).resolves.toBe("replaced");
    await expect(page).resolves.toBe("read");
  });
});
