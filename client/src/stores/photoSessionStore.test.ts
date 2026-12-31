/** The editor's pictures between the screens: none may vanish that was neither sent nor thrown away, and no file may stay. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const discard = vi.hoisted(() => vi.fn<(file: { path: string }) => Promise<void>>(async () => {}));
vi.mock("@capacitor/core", async (load) => ({ ...await load<typeof import("@capacitor/core")>(), registerPlugin: () => ({ discard }) }));

import type { Media } from "../native/videoEdit";
import { discardSession, resetPhotoSessions, usePhotoSessionStore, type PhotoSession } from "./photoSessionStore";

const store = () => usePhotoSessionStore.getState();
const film = (name: string): Media => ({ path: `/shots/${name}`, name, size: 1, mimeType: "video/mp4", from: "camera" });
const namesOf = (session?: PhotoSession) => session?.items.map((item) => item.media.name) ?? [];
const here = () => namesOf(store().sessions.k);
const idOf = (name: string) => store().sessions.k.items.find((item) => item.media.name === name)!.id;
const gone = () => discard.mock.calls.map(([{ path }]) => path);
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => { resetPhotoSessions(); discard.mockClear(); });

describe("photoSessionStore", () => {
  it("should take only what is sent, and leave the rest open with its own state", () => {
    store().add("k", [film("a"), film("b"), film("c")]);
    store().change("k", () => ({ part: 0.5, stopper: new AbortController(), currentId: idOf("a") }));
    const sent = store().take("k", [idOf("a"), idOf("b")]);
    expect([namesOf(sent), here()]).toEqual([["a", "b"], ["c"]]);
    expect(store().sessions.k).toMatchObject({ part: null, stopper: null, currentId: idOf("c") });
    discardSession(sent!);
    expect(gone()).toEqual(["/shots/a", "/shots/b"]);
  });

  it("should close when nothing is left", () => {
    store().add("k", [film("a")]);
    store().take("k", [idOf("a")]);
    expect(store().sessions).toEqual({});
  });

  it("should keep every number when something comes back beside what is being made", () => {
    store().add("k", [film("a")]);
    const failed = store().take("k", [idOf("a")])!;
    store().add("k", [film("b")]);
    const making = idOf("b");
    store().change("k", () => ({ part: 0.3 }));
    store().putBack("k", failed);
    expect(here()).toEqual(["a", "b"]);
    expect(idOf("b")).toBe(making);
    expect(idOf("a")).not.toBe(making);
    expect(store().sessions.k).toMatchObject({ part: 0.3, currentId: making });
    expect(namesOf(store().take("k", [making]))).toEqual(["b"]);
    expect(here()).toEqual(["a"]);
  });

  it("should discard the frames of a sticker that are made while something comes back, and those made twice", async () => {
    const cat = new Blob(["cat"]), dog = new Blob(["dog"]);
    store().add("k", [film("a")]);
    store().sessions.k.frames.set(cat, Promise.resolve("/shots/cat1"));
    const failed = store().take("k", [idOf("a")])!;
    store().add("k", [film("b")]);
    // The one that is being made holds on to this map.
    const { frames } = store().sessions.k;
    frames.set(cat, Promise.resolve("/shots/cat2"));
    store().putBack("k", failed);
    frames.set(dog, Promise.resolve("/shots/dog"));
    store().close("k");
    await settle();
    expect(gone().sort()).toEqual(["/shots/a", "/shots/b", "/shots/cat1", "/shots/cat2", "/shots/dog"]);
  });

  it("should never lose a picture, whatever is added, sent, failed and thrown away in between", () => {
    for (let seed = 1; seed <= 300; seed++) {
      let state = seed * 7919;
      const random = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
      resetPhotoSessions();
      discard.mockClear();
      const added: string[] = [], over: string[] = [];
      const away: PhotoSession[] = [];
      for (let i = 0; i < 25; i++) {
        const open = store().sessions.k;
        switch (random(6)) {
          case 0: case 1: {
            const more = Array.from({ length: 1 + random(3) }, (_, n) => `${i}-${n}`);
            added.push(...more);
            store().add("k", more.map(film));
            break;
          }
          case 2: case 3: {
            const some = open?.items.filter(() => random(2)).map((item) => item.id) ?? [];
            const taken = some.length ? store().take("k", some) : undefined;
            if (taken) away.push(taken);
            break;
          }
          case 4: {
            const back = away.shift();
            if (back) store().putBack("k", back);
            break;
          }
          default: {
            const sent = away.shift();
            if (sent) { over.push(...namesOf(sent)); discardSession(sent); }
          }
        }
        const ids = [...(store().sessions.k?.items ?? []), ...away.flatMap((one) => one.items)].map((item) => item.id);
        expect(new Set(ids).size, `seed ${seed} numbers`).toBe(ids.length);
        expect([...here(), ...away.flatMap(namesOf), ...over].sort(), `seed ${seed}`).toEqual([...added].sort());
        expect(gone().sort(), `seed ${seed} files`).toEqual(over.map((name) => `/shots/${name}`).sort());
        if (store().sessions.k) expect(store().sessions.k.items.map((item) => item.id)).toContain(store().sessions.k.currentId);
      }
    }
  });
});
