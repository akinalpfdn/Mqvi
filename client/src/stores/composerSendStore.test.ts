/** What was sent and is not out yet: each goes once with what it was given, and nothing of it is lost or left on the phone. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ discard: vi.fn(async () => {}), release: vi.fn() }));
vi.mock("@capacitor/core", async (load) => ({ ...await load<typeof import("@capacitor/core")>(), registerPlugin: () => ({ discard: phone.discard }) }));
vi.mock("../utils/nativePicker", () => ({ releaseNativeFile: phone.release }));

import type { MentionText } from "../utils/mentions";
import { endSends, onReturned, resetComposerSends, useComposerSendStore, type ComposerSend, type Returned } from "./composerSendStore";
import { useMobileStore } from "./mobileStore";
import { useOutboxStore } from "./outboxStore";
import { resetPhotoSessions, usePhotoSessionStore } from "./photoSessionStore";

const store = () => useComposerSendStore.getState();
const text = (value: string): MentionText => ({ text: value, mentions: [] });
const file = (name: string) => new File([name], name, { type: "video/quicktime" });
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const released = () => phone.release.mock.calls.map(([one]) => one.name);
const waiting = () => (store().sends.k ?? []).map((send) => send.files.map((one) => one.name));

type Call = { text: string; files: string[]; signal?: AbortSignal; nonce: string; answer: (ok: boolean) => void };
let calls: Call[];
function send(value: string, files: File[] = [], over: Partial<ComposerSend> = {}) {
  return store().add("k", {
    written: text(value), files, reply: null, hasDraft: true, toOutbox: false,
    go: (left, upload, nonce) => new Promise((answer) => { calls.push({ text: value, files: left.map((one) => one.name), signal: upload?.signal, nonce, answer }); }),
    ...over,
  });
}
/** Photos of the editor, as it hands them over. */
function photos(...names: string[]) {
  const files = names.map((name) => new File([name], name, { type: "image/jpeg" }));
  usePhotoSessionStore.getState().add("k", files);
  const { items } = usePhotoSessionStore.getState().sessions.k;
  const ids = files.map((one) => items.find((item) => item.media === one)!.id);
  return { files, photos: { session: usePhotoSessionStore.getState().take("k", ids)!, idOf: new Map(files.map((one, i) => [one, ids[i]])) } };
}
const inEditor = () => usePhotoSessionStore.getState().sessions.k?.items.map((item) => item.media.name) ?? [];
const draft = () => useMobileStore.getState().drafts.k?.text;

beforeEach(() => {
  resetComposerSends();
  resetPhotoSessions();
  useMobileStore.setState({ drafts: {} });
  vi.clearAllMocks();
  calls = [];
});

describe("composerSendStore", () => {
  it("should begin at once, and go on one by one", async () => {
    send("a");
    send("b");
    expect(calls.map((call) => call.text)).toEqual(["a"]);
    calls[0].answer(true);
    await settle();
    expect(calls.map((call) => call.text)).toEqual(["a", "b"]);
  });

  it("should let others go before one whose files are still being made", async () => {
    const id = send("made", [], { go: undefined });
    send("text");
    expect(calls.map((call) => call.text)).toEqual(["text"]);
    calls[0].answer(true);
    await settle();
    store().ready("k", id, { files: [file("v")], go: async () => true });
    await settle();
    expect(store().sends).toEqual({});
  });

  it("should take the phone's own file away once it is sent, but leave it to the outbox", async () => {
    send("", [file("here")]);
    calls[0].answer(true);
    await settle();
    send("", [file("outbox")], { toOutbox: true });
    calls[1].answer(true);
    await settle();
    expect(released()).toEqual(["here"]);
  });

  it("should take it away with the outbox's entry, whether that was sent or thrown away", () => {
    useOutboxStore.getState().add({
      nonce: "n", kind: "dm", conversationId: "d", content: "", files: [file("v")], attachments: [], replyToId: null,
      referencedMessage: null, createdAt: "", status: "failed", failure: "transient",
    });
    expect(released()).toEqual([]);
    useOutboxStore.getState().remove("n");
    expect(released()).toEqual(["v"]);
  });

  it("should give everything back to the field that is open, and keep the phone's file for the next try", async () => {
    const back: Returned[] = [];
    const close = onReturned("k", (one) => { back.push(one); });
    send("a", [file("v")]);
    calls[0].answer(false);
    await settle();
    close();
    expect(back.map((one) => [one.written.text, one.files.map((f) => f.name)])).toEqual([["a", ["v"]]]);
    expect(released()).toEqual([]);
    expect(draft()).toBeUndefined();
  });

  it("should give the text to the draft and the photos to the editor when no field is open", async () => {
    useMobileStore.getState().updateDraft("k", (d) => ({ ...d, text: "later" }));
    const made = photos("p");
    send("a", [file("v"), ...made.files], { photos: made.photos });
    calls[0].answer(false);
    await settle();
    expect([draft(), inEditor()]).toEqual(["a\nlater", ["p"]]);
    expect(released()).toEqual(["v"]);
  });

  it("should put what comes back where it was sent, also when a later one was given up first or a text was changed", async () => {
    useMobileStore.getState().updateDraft("k", (d) => ({ ...d, text: "later" }));
    const two = file("2");
    send("one");
    const id = send("two", [two]);
    store().takeAway("k", id, two);
    calls[0].answer(false);
    await settle();
    expect(draft()).toBe("one\ntwo\nlater");
    send("three");
    useMobileStore.getState().updateDraft("k", (d) => ({ ...d, text: "one!\ntwo" }));
    calls[1].answer(false);
    await settle();
    expect(draft()).toBe("three\none!\ntwo");
  });

  it("should count a send that breaks off as one that did not go", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send("a", [], { go: async () => { throw new Error("no key"); } });
    send("b");
    await settle();
    expect([draft(), calls.map((call) => call.text)]).toEqual(["a", ["b"]]);
  });

  it("should not bring back a photo that was taken away when the rest fails", async () => {
    send("first");
    const made = photos("p", "q");
    const id = send("two", made.files, { photos: made.photos });
    store().takeAway("k", id, made.files[0]);
    expect(waiting()).toEqual([[], ["q"]]);
    calls[0].answer(true);
    await settle();
    calls[1].answer(false);
    await settle();
    expect([calls[1].files, inEditor()]).toEqual([["q"], ["q"]]);
  });

  it("should leave alone what is on its way already, and stop it by its own button", async () => {
    const one = file("v");
    const id = send("a", [one]);
    store().takeAway("k", id, one);
    expect(waiting()).toEqual([["v"]]);
    store().stop("k");
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it("should send nothing more and write nothing back when the conversation is over, but keep its photos", async () => {
    send("going", [file("v")]);
    const made = photos("p");
    send("waiting", made.files, { photos: made.photos });
    endSends((key) => key === "k");
    expect(calls[0].signal?.aborted).toBe(true);
    calls[0].answer(false);
    await settle();
    expect(calls).toHaveLength(1);
    expect([store().sends, draft(), inEditor()]).toEqual([{}, undefined, ["p"]]);
  });

  it("should forget everything at sign-out, also what is answered later", async () => {
    send("going", [file("v")]);
    const made = photos("p");
    send("waiting", made.files, { photos: made.photos });
    resetComposerSends();
    expect(calls[0].signal?.aborted).toBe(true);
    calls[0].answer(false);
    await settle();
    expect([calls.length, store().sends, store().progress, draft(), inEditor()]).toEqual([1, {}, {}, undefined, []]);
    expect(released()).toEqual(["v", "p"]);
  });

  it("should not wait for a send of before the sign-out that is never answered", () => {
    send("old");
    resetComposerSends();
    send("new");
    expect(calls.map((call) => call.text)).toEqual(["old", "new"]);
  });

  it("should give a sticker that is picked again its number, but not once something else went", async () => {
    const again = () => send("", [], { alone: "cat" });
    for (const isSent of [false, false]) { again(); calls.at(-1)!.answer(isSent); await settle(); }
    send("text");
    calls[2].answer(true);
    await settle();
    again();
    expect(calls[1].nonce).toBe(calls[0].nonce);
    expect(calls[3].nonce).not.toBe(calls[0].nonce);
  });

  it("should give a message another number when something is taken out of it", async () => {
    const [a, b] = [file("a"), file("b")];
    send("", [a, b]);
    calls[0].answer(false);
    await settle();
    send("first");
    const id = send("", [a, b]);
    store().takeAway("k", id, b);
    calls[1].answer(true);
    await settle();
    expect(calls[2].files).toEqual(["a"]);
    expect(calls[2].nonce).not.toBe(calls[0].nonce);
  });

  it("should not take a number along into another account or a conversation that is over", async () => {
    for (const end of [resetComposerSends, () => endSends(() => true)]) {
      calls = [];
      send("a");
      calls[0].answer(false);
      await settle();
      end();
      send("a");
      expect(calls[1].nonce).not.toBe(calls[0].nonce);
      calls[1].answer(true);
      await settle();
    }
  });

  it("should send each file once or give it back once, in any order of events", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (let seed = 1; seed <= 200; seed++) {
      let state = seed * 7919;
      const random = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
      resetComposerSends();
      useMobileStore.setState({ drafts: {} });
      calls = [];
      const made: string[] = [], away: string[] = [], back: string[] = [], out: string[] = [];
      let close: (() => void) | undefined, answered = 0;
      phone.release.mockReset().mockImplementation((one: File) => { away.push(one.name); });
      for (let i = 0; i < 25; i++) {
        switch (random(5)) {
          case 0: case 1: {
            const files = Array.from({ length: 1 + random(2) }, (_, n) => file(`${i}-${n}`));
            made.push(...files.map((one) => one.name));
            send(`${i}`, files, { hasDraft: false });
            break;
          }
          case 2: {
            const list = store().sends.k ?? [];
            const one = list[random(list.length || 1)];
            if (one) store().takeAway("k", one.id, one.files[0]);
            break;
          }
          case 3: {
            if (close) { close(); close = undefined; } else close = onReturned("k", (one) => { back.push(...one.files.map((f) => f.name)); });
            break;
          }
          default: {
            const call = calls[answered];
            if (!call) break;
            answered++;
            const ok = !!random(2);
            if (ok) out.push(...call.files);
            call.answer(ok);
            await settle();
          }
        }
        // Sent and given up ones are off the phone; those given back are the field's; the rest still waits.
        const held = waiting().flat();
        expect([...held, ...back, ...away].sort(), `seed ${seed}`).toEqual([...made].sort());
        expect(new Set(out).size, `seed ${seed} twice`).toBe(out.length);
        expect(out.every((name) => away.includes(name)), `seed ${seed} left behind`).toBe(true);
      }
      close?.();
    }
  });
});
