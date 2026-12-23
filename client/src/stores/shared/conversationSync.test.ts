import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { APIResponse, ChangesOf, DMMessage, PageOf } from "../../types";
import { MessageLog } from "../../test/messageLog";
import {
  createConversationSync, emptyLists, REORDER_MS, type ConversationSync, type SyncedLists,
} from "./conversationSync";

const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const message = (_: string, n: number) =>
  // Only the fields the engine reads.
  ({ id: "m" + n, user_id: "bob", content: "v1", encryption_version: 0, created_at: at(n), reactions: [], is_pinned: false }) as unknown as DMMessage;

type Answer<D> = APIResponse<D>;

let server: MessageLog<DMMessage>;
let lists: SyncedLists<DMMessage>;
let sync: ConversationSync<DMMessage>;
let open: Set<string>;
let onScreen: Set<string>;
let retired: string[];
let pinReads: string[];
let agrees: boolean;
let mustWait: boolean;
let hintSpreadMs: number;
/** The network: what stands between a request and the server's answer. */
let status: number;
let hold: Promise<void> | undefined;
const pages = vi.fn();
const feeds = vi.fn();

async function answer<D>(read: () => D): Promise<Answer<D>> {
  const failing = status;
  // The server answers when it is asked; `hold` keeps the answer on the wire.
  const data = read();
  await hold;
  return failing === 200 ? { success: true, data } : { success: false, httpStatus: failing };
}

const ids = (id = "a") => lists.messagesByChannel[id]?.map((m) => m.id);
const text = (messageId: string, id = "a") => lists.messagesByChannel[id]?.find((m) => m.id === messageId)?.content;
const reads = () => pages.mock.calls.length + feeds.mock.calls.length;

function gate() {
  let release!: () => void; // The executor below assigns it at once.
  hold = new Promise<void>((resolve) => { release = resolve; });
  return () => { hold = undefined; release(); };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  pages.mockReset();
  feeds.mockReset();
  server = new MessageLog(message);
  lists = emptyLists;
  open = new Set(["a"]);
  onScreen = new Set(["a"]);
  retired = [];
  pinReads = [];
  agrees = true;
  mustWait = false;
  hintSpreadMs = 0;
  status = 200;
  hold = undefined;
  sync = createConversationSync<DMMessage>({
    lists: () => lists,
    write: (patch) => { lists = { ...lists, ...patch(lists) }; },
    owner: () => "me",
    isOpen: (id) => open.has(id),
    isOnScreen: (id) => onScreen.has(id),
    readPage: (id, before, limit) => {
      pages(id, before, limit);
      return answer<PageOf<DMMessage>>(() => server.page(id, before, limit));
    },
    readChanges: (id, after) => {
      feeds(id, after);
      return answer<ChangesOf<DMMessage>>(() => server.changes(id, after));
    },
    watch: {
      begin: () => ({ unchanged: () => true, pending: () => true, close: () => {} }),
      edit: () => {}, remove: () => {}, cancel: () => {},
    },
    open: async (_, messages, current) => (current() ? messages : undefined),
    mustWait: () => mustWait,
    retire: (id) => { retired.push(id); sync.forget(id); },
    agrees: () => agrees,
    hasUnseen: () => false,
    received: () => {},
    edited: () => {},
    deleted: () => {},
    pinsChanged: (id) => { pinReads.push(id); },
    get hintSpreadMs() { return hintSpreadMs; },
  });
  server.create("a", 1, 50);
  await sync.makeCurrent("a");
  pages.mockClear();
  feeds.mockClear();
});

afterEach(() => {
  sync.forgetAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("live changes", () => {
  it("should show a change that follows the position without asking the server", async () => {
    const [m51] = server.create("a", 51);
    sync.created("a", m51);
    const edit = server.edit("a", "m3", "v2");
    sync.edited("a", edit);
    sync.removed("a", "m4", server.remove("a", "m4"));

    await vi.advanceTimersByTimeAsync(60_000);

    expect(ids()).toEqual(server.ids("a"));
    expect(text("m3")).toBe("v2");
    expect(reads()).toBe(0);
  });

  it("should not take another conversation's changes for a gap", async () => {
    server.create("b", 1, 20);
    sync.created("a", server.create("a", 51)[0]);

    await vi.advanceTimersByTimeAsync(1000);

    expect(reads()).toBe(0);
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should show a change past a gap at once and then fill the gap from the feed", async () => {
    const [, m52] = server.create("a", 51, 52);
    sync.created("a", m52);
    expect(ids()?.at(-1)).toBe("m52");
    expect(sync.isBehind("a")).toBe(true);

    await vi.advanceTimersByTimeAsync(REORDER_MS);

    expect(ids()).toEqual(server.ids("a"));
    expect(sync.isBehind("a")).toBe(false);
    expect(feeds).toHaveBeenCalledTimes(1);
    expect(pages).not.toHaveBeenCalled();
  });

  it("should put two events that swapped places in order without a read", async () => {
    const [m51, m52] = server.create("a", 51, 52);
    sync.created("a", m52);
    sync.edited("a", server.edit("a", "m52", "v2"));
    sync.created("a", m51);

    await vi.advanceTimersByTimeAsync(1000);

    expect(reads()).toBe(0);
    expect(sync.isBehind("a")).toBe(false);
    expect(text("m52")).toBe("v2");
    expect(ids()).toEqual(server.ids("a"));
  });

  it("should not let an edit announced late undo the one after it", async () => {
    const v2 = server.edit("a", "m3", "v2");
    const v3 = server.edit("a", "m3", "v3");
    sync.edited("a", v3);
    sync.edited("a", v2);
    expect(text("m3")).toBe("v3");
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should ignore an event its page already covers", async () => {
    const [m51] = server.create("a", 51);
    const old = server.edit("a", "m51", "v2");
    server.edit("a", "m51", "v3");
    server.create("a", 52);
    const gone = server.remove("a", "m52");
    await sync.readLatest("a");
    expect(text("m51")).toBe("v3");

    sync.created("a", m51);
    sync.edited("a", old);
    sync.removed("a", "m52", gone);

    expect(text("m51")).toBe("v3");
    expect(ids()).toEqual(server.ids("a"));
  });

  it("should not make a list out of a live message when nothing was read", async () => {
    sync.created("b", server.create("b", 1, 30)[29]);
    expect(ids("b")).toBeUndefined();

    await sync.makeCurrent("b");
    expect(ids("b")).toEqual(server.ids("b"));
  });

  it("should leave a gap in a conversation that is not on screen for when it is opened", async () => {
    onScreen.clear();
    sync.created("a", server.create("a", 51, 52)[1]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(0);
    expect(sync.isBehind("a")).toBe(true);

    onScreen.add("a");
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
    expect(sync.isBehind("a")).toBe(false);
  });
});

describe("live messages of a conversation whose history is not held", () => {
  const mine = (n: number) => ({ ...server.create("b", n)[0], user_id: "me", client_nonce: "n" + n });
  const arrived = () => lists.arrivedByChannel.b?.map((m) => m.id);

  it("should be kept apart from the history until it is read, then be part of it", async () => {
    server.create("b", 1, 30);
    sync.created("b", mine(31));
    expect(ids("b")).toBeUndefined();
    expect(arrived()).toEqual(["m31"]);

    await sync.makeCurrent("b");
    expect(ids("b")).toEqual(server.ids("b"));
    // The row on screen must not be mounted again.
    expect(lists.messagesByChannel.b.at(-1)?.client_nonce).toBe("n31");
    expect(arrived()).toBeUndefined();
  });

  it("should follow edits and deletes", () => {
    sync.created("b", mine(1));
    sync.created("b", mine(2));
    sync.edited("b", server.edit("b", "m1", "v2"));
    sync.removed("b", "m2", server.remove("b", "m2"));
    expect(lists.arrivedByChannel.b.map((m) => [m.id, m.content])).toEqual([["m1", "v2"]]);
  });

  it("should survive a failed read", async () => {
    status = 400;
    sync.created("b", mine(1));
    await sync.makeCurrent("b");
    sync.interrupted();
    expect(arrived()).toEqual(["m1"]);
  });

  it("should go on top of rows restored from the device cache", () => {
    const [m1] = server.create("b", 1);
    sync.created("b", mine(2));
    sync.restore("b", [m1], false, m1.change_seq);
    expect(ids("b")).toEqual(["m1", "m2"]);
    expect(arrived()).toBeUndefined();
  });

  it("should not grow without end", () => {
    for (const message of server.create("b", 1, 130)) sync.created("b", message);
    expect(arrived()).toHaveLength(100);
    expect(arrived()?.at(-1)).toBe("m130");
  });

  it("should go when the conversation is dropped", () => {
    sync.created("b", mine(1));
    sync.forget("b");
    expect(arrived()).toBeUndefined();
  });
});

describe("bulk hints", () => {
  it("should read the changes, spread over the given time", async () => {
    hintSpreadMs = 1000;
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    server.remove("a", "m10");
    server.remove("a", "m11");
    sync.hinted("a", server.head);

    await vi.advanceTimersByTimeAsync(REORDER_MS + 499);
    expect(reads()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);

    expect(ids()).toEqual(server.ids("a"));
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should do nothing for a hint the position already covers", async () => {
    server.remove("a", "m10");
    await sync.readLatest("a");
    feeds.mockClear();
    sync.hinted("a", server.head);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reads()).toBe(0);
  });
});

describe("catching up", () => {
  it("should bring creates, edits, deletes and pins to loaded scrollback and keep it", async () => {
    server.create("a", 51, 200);
    sync.forget("a");
    await sync.makeCurrent("a");
    for (let i = 0; i < 3; i++) await sync.readOlder("a");
    expect(ids()).toHaveLength(200);
    pages.mockClear();

    server.edit("a", "m20", "v2");
    server.remove("a", "m30");
    server.pin("a", "m40");
    server.create("a", 201);
    sync.interrupted();
    await sync.makeCurrent("a");

    expect(ids()).toEqual(server.ids("a"));
    expect(text("m20")).toBe("v2");
    expect(lists.messagesByChannel.a.find((m) => m.id === "m40")?.is_pinned).toBe(true);
    expect(pinReads).toEqual(["a"]);
    expect(pages).not.toHaveBeenCalled();
  });

  it("should take the newest page when more changed than one feed answer holds", async () => {
    server.create("a", 51, 400);
    sync.interrupted();
    await sync.makeCurrent("a");

    expect(feeds).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(server.ids("a").slice(-50));
    expect(lists.hasMoreByChannel.a).toBe(true);
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should take the newest page when the log was pruned past its position", async () => {
    server.edit("a", "m2", "v2");
    server.prune();
    sync.interrupted();
    await sync.makeCurrent("a");
    expect(text("m2")).toBe("v2");
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should adopt a lower head after the server was restored from an older copy", async () => {
    const later = server.create("a", 51, 60).at(-1);
    await sync.readLatest("a");
    server.remove("a", "m60");
    server.restoreTo(50);
    sync.interrupted();
    await sync.makeCurrent("a");
    expect(sync.position("a")).toBe(50);

    const [m61] = server.create("a", 61);
    sync.created("a", m61);
    expect(ids()?.at(-1)).toBe("m61");
    expect(sync.position("a")).toBe(m61.change_seq);
    expect(later?.change_seq).toBeGreaterThan(m61.change_seq ?? 0);
  });

  it("should keep events that arrive during a read when its answer is older than they are", async () => {
    server.create("a", 51);
    sync.interrupted();
    const release = gate();
    const reading = sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(0);
    sync.created("a", server.create("a", 52)[0]);
    sync.edited("a", server.edit("a", "m51", "v2"));
    sync.removed("a", "m5", server.remove("a", "m5"));
    release();
    await reading;

    expect(ids()).toEqual(server.ids("a"));
    expect(text("m51")).toBe("v2");
    expect(sync.isBehind("a")).toBe(false);
  });

  it("should keep events that arrive while the newest page is read", async () => {
    server.prune();
    server.create("a", 51);
    server.prune();
    sync.interrupted();
    const release = gate();
    const reading = sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(0);
    release();
    const held = gate();
    await vi.advanceTimersByTimeAsync(0);
    expect(pages).toHaveBeenCalledTimes(1);
    sync.created("a", server.create("a", 52)[0]);
    sync.removed("a", "m51", server.remove("a", "m51"));
    held();
    await reading;
    expect(ids()).toEqual(server.ids("a").slice(-50));
  });

  it("should not put an event back over an answer that is newer", async () => {
    sync.interrupted();
    const v2 = server.edit("a", "m3", "v2");
    server.edit("a", "m3", "v3");
    const release = gate();
    const reading = sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(0);
    sync.edited("a", v2);
    release();
    await reading;
    expect(text("m3")).toBe("v3");
  });

  it("should notice a gap behind an event that arrived during a read", async () => {
    sync.interrupted();
    const release = gate();
    const reading = sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(0);
    const [, m52] = server.create("a", 51, 52);
    sync.created("a", m52);
    release();
    await reading;
    expect(sync.isBehind("a")).toBe(true);

    await vi.advanceTimersByTimeAsync(REORDER_MS);
    expect(ids()).toEqual(server.ids("a"));
  });

  it("should share one read between callers", async () => {
    sync.interrupted();
    await Promise.all([sync.makeCurrent("a"), sync.readLatest("a"), sync.makeCurrent("a")]);
    expect(reads()).toBe(1);
  });

  it("should start over when the connection drops during a read", async () => {
    sync.interrupted();
    const release = gate();
    const stale = sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(0);
    server.create("a", 51);
    sync.interrupted();
    release();
    await sync.makeCurrent("a");
    await stale;
    expect(ids()).toEqual(server.ids("a"));
  });

  it("should not put messages it cannot open yet over the ones on screen", async () => {
    server.create("a", 51);
    sync.interrupted();
    mustWait = true;
    await sync.makeCurrent("a");
    expect(ids()).toHaveLength(50);
    expect(sync.isBehind("a")).toBe(true);

    mustWait = false;
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
  });

  it("should read a page after two answers something else disagreed with", async () => {
    agrees = false;
    sync.interrupted();
    await sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(pages).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(pages).toHaveBeenCalledTimes(1);
  });
});

describe("failures", () => {
  it("should keep the conversation behind and try again until the server answers", async () => {
    server.create("a", 51);
    sync.interrupted();
    status = 503;
    await sync.makeCurrent("a");
    expect(sync.isBehind("a")).toBe(true);
    expect(lists.failedByChannel.a).toBeUndefined();

    status = 200;
    await vi.advanceTimersByTimeAsync(1000);
    expect(ids()).toEqual(server.ids("a"));
    expect(sync.isBehind("a")).toBe(false);
  });

  it.each([400, 503])("should know a conversation is behind after a check that failed with %i", async (code) => {
    status = code;
    await sync.readLatest("a");
    expect(sync.isBehind("a")).toBe(true);
  });

  it("should say so when it stops trying, and recover by hand", async () => {
    server.create("a", 51);
    sync.interrupted();
    status = 503;
    await sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads()).toBe(5);
    expect(lists.failedByChannel.a).toBe(true);
    expect(sync.isBehind("a")).toBe(true);

    status = 200;
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
    expect(lists.failedByChannel.a).toBeUndefined();
  });

  it("should show a failed first read instead of an empty conversation", async () => {
    sync.forget("a");
    status = 503;
    void sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(500);
    expect(lists.loadingByChannel.a).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(lists.loadingByChannel.a).toBeUndefined();
    expect(lists.failedByChannel.a).toBe(true);
    expect(ids()).toBeUndefined();
  });

  it("should not try again for a closed conversation, nor forget that it is behind", async () => {
    server.create("a", 51);
    sync.interrupted();
    open.clear();
    status = 503;
    await sync.makeCurrent("a");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads()).toBe(1);

    open.add("a");
    status = 200;
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
  });

  it.each([403, 404])("should ask the page before giving up a conversation whose feed answers %i", async (code) => {
    sync.interrupted();
    status = code;
    await sync.makeCurrent("a");
    expect(feeds).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledTimes(1);
    expect(retired).toEqual(["a"]);
    expect(ids()).toBeUndefined();
  });
});

describe("older pages", () => {
  beforeEach(async () => {
    server.create("a", 51, 200);
    sync.forget("a");
    await sync.makeCurrent("a");
  });

  it("should apply changes that arrive while the page is on its way", async () => {
    const release = gate();
    const reading = sync.readOlder("a");
    await vi.advanceTimersByTimeAsync(0);
    sync.edited("a", server.edit("a", "m120", "v2"));
    sync.removed("a", "m121", server.remove("a", "m121"));
    release();
    expect(await reading).toBe("loaded");
    expect(text("m120")).toBe("v2");
    expect(ids()).toEqual(server.ids("a").slice(-99));
  });

  it("should apply a feed answer that arrives while the page is on its way", async () => {
    const release = gate();
    const reading = sync.readOlder("a");
    await vi.advanceTimersByTimeAsync(0);
    hold = undefined;
    server.edit("a", "m120", "v2");
    server.remove("a", "m121");
    sync.interrupted();
    await sync.makeCurrent("a");
    release();
    expect(await reading).toBe("loaded");
    expect(text("m120")).toBe("v2");
    expect(ids()).toEqual(server.ids("a").slice(-99));
  });

  it("should not put a page above rows that were replaced", async () => {
    const release = gate();
    const reading = sync.readOlder("a");
    await vi.advanceTimersByTimeAsync(0);
    hold = undefined;
    server.create("a", 201, 500);
    sync.interrupted();
    await sync.makeCurrent("a");
    release();
    expect(await reading).toBe("skipped");
    expect(ids()).toEqual(server.ids("a").slice(-50));
    expect(lists.loadingMoreByChannel.a).toBeUndefined();
  });

  it("should not trust a page read before the rows below it were replaced", async () => {
    const release = gate();
    const reading = sync.readOlder("a");
    await vi.advanceTimersByTimeAsync(0);
    hold = undefined;
    server.edit("a", "m120", "v2");
    server.prune();
    sync.interrupted();
    await sync.makeCurrent("a");
    release();
    expect(await reading).toBe("skipped");
    expect(await sync.readOlder("a")).toBe("loaded");
    expect(text("m120")).toBe("v2");
  });

  it("should catch up when the oldest message was deleted unnoticed", async () => {
    server.remove("a", "m151");
    expect(await sync.readOlder("a")).toBe("skipped");
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()?.[0]).toBe("m152");
    expect(lists.hasMoreByChannel.a).toBe(true);
    expect(await sync.readOlder("a")).toBe("loaded");
    expect(ids()).toEqual(server.ids("a").slice(-99));
  });
});

describe("the device cache", () => {
  it("should ask only for what changed since the saved position", async () => {
    const rows = lists.messagesByChannel.a;
    const position = sync.position("a");
    sync.forget("a");
    server.create("a", 51);
    server.edit("a", "m1", "v2");
    sync.restore("a", rows, false, position);
    expect(ids()).toHaveLength(50);
    expect(sync.isBehind("a")).toBe(true);

    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
    expect(text("m1")).toBe("v2");
    expect(pages).not.toHaveBeenCalled();
  });

  it("should read the newest page for rows saved without a position", async () => {
    const rows = lists.messagesByChannel.a.slice(-10);
    sync.forget("a");
    sync.restore("a", rows, false);
    await sync.makeCurrent("a");
    expect(feeds).not.toHaveBeenCalled();
    expect(ids()).toEqual(server.ids("a"));
  });
});

describe("a server without the change log", () => {
  beforeEach(async () => {
    server.positions = false;
    sync.forget("a");
    await sync.makeCurrent("a");
    pages.mockClear();
  });

  it("should apply its events and read the newest page after an interruption", async () => {
    sync.created("a", server.create("a", 51)[0]);
    expect(ids()?.at(-1)).toBe("m51");
    server.create("a", 52);
    sync.interrupted();
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a"));
    expect(feeds).not.toHaveBeenCalled();
  });

  it("should drop the rows before a gap it cannot rule out", async () => {
    server.create("a", 51, 149);
    sync.created("a", server.create("a", 150)[0]);
    sync.interrupted();
    await sync.makeCurrent("a");
    expect(ids()).toEqual(server.ids("a").slice(-51));
  });
});
