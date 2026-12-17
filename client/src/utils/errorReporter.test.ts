/** Client error reports: scrubbed before they leave, sent once per kind of error, in small batches. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@capacitor/app", () => ({ App: { getInfo: vi.fn() } }));

import { FLUSH_DELAY_MS, createErrorReporter, errorEventDetails, installErrorReporting, scrubRoute, scrubText, type ClientErrorReport } from "./errorReporter";

describe("installErrorReporting in a production build", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("batches approved media fields by scope and discards stale account reports", () => {
    vi.useFakeTimers();
    vi.stubEnv("DEV", false);
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    const reporting = installErrorReporting();
    const owner = (user_id: string) => localStorage.setItem("access_token", "a." + btoa(JSON.stringify({ user_id })) + ".c");
    owner("one");
    const details = { code: 403, scope: "channel" as const, url: "secret", token: "secret" };
    reporting.reportMedia("soundboard.download.failed", details);
    reporting.reportMedia("soundboard.download.failed", details);
    reporting.reportMedia("soundboard.download.failed", { scope: "dm", code: 403 });
    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    reporting.reportMedia("video.camera.failed");
    owner("two");
    reporting.reportMedia("soundboard.download.failed", details);
    reporting.reportMedia("apns.voip.accepted" as never);
    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    localStorage.removeItem("access_token");
    reporting.reportMedia("pip.start.failed");
    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    vi.useRealTimers();
    expect(send).toHaveBeenCalledTimes(2);
    const batches = (send.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(String(init.body)).errors);
    expect(batches.map((batch) => batch.length)).toEqual([2, 1]);
    expect(batches[1][0].event).toBe("soundboard.download.failed");
    const [, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).not.toContain("secret");
    expect(JSON.parse(String(init.body)).errors[0]).toMatchObject({
      event: "soundboard.download.failed", scope: "channel", code: 403, stack: "", route: "",
    });
    reporting.dispose();
  });

  it("isolates media and retries a throttled error only once", async () => {
    vi.useFakeTimers();
    vi.stubEnv("DEV", false);
    localStorage.setItem("access_token", "a." + btoa(JSON.stringify({ user_id: "one" })) + ".c");
    const send = vi.fn(async (_url: string, init: RequestInit) =>
      new Response(null, { status: String(init.body).includes("video.camera") ? 204 : 429,
        headers: { "Retry-After": "3" } }));
    vi.stubGlobal("fetch", send);
    const reporting = installErrorReporting();
    reporting.reportMedia("video.camera.failed");
    reporting.reportFailure("oops", "");
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([, init]) => JSON.parse(String(init.body)).errors.length)).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(120000);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][1].body).toContain("oops");
    reporting.dispose();
    localStorage.removeItem("access_token");
  });

  it.each(["logout", "dispose", "daily"])("drops delayed retries on %s", async (reason) => {
    vi.useFakeTimers();
    vi.stubEnv("DEV", false);
    localStorage.setItem("access_token", "a." + btoa(JSON.stringify({ user_id: "one" })) + ".c");
    const send = vi.fn(async () => new Response(null, { status: 429,
      headers: { "Retry-After": reason === "daily" ? "86400" : "60" } }));
    vi.stubGlobal("fetch", send);
    const reporting = installErrorReporting();
    reporting.reportMedia("video.camera.failed");
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    if (reason === "logout") localStorage.removeItem("access_token");
    if (reason === "dispose") reporting.dispose();
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledOnce();
    reporting.dispose();
    localStorage.removeItem("access_token");
  });

  it("sends ordinary reports without keepalive", () => {
    vi.useFakeTimers();
    vi.stubEnv("DEV", false);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const reporting = installErrorReporting();

    window.dispatchEvent(new ErrorEvent("error", { error: new Error("plain"), message: "plain" }));
    vi.advanceTimersByTime(FLUSH_DELAY_MS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].keepalive).toBe(false);
    reporting.dispose();
    vi.useRealTimers();
  });

  it("sends a render crash again without keepalive when the engine refuses keepalive", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Preflight request for request with keepalive specified is currently not supported"))
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const reporting = installErrorReporting();

    reporting.reportRenderCrash(new TypeError("x is undefined"));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    const [first, second] = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(first[1].keepalive).toBe(true);
    expect(second[1].keepalive).toBe(false);
    expect(second[1].body).toBe(first[1].body);
    reporting.dispose();
  });

  it("sends a render crash the root boundary caught at once, with its component stack", () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem("access_token", "signed-in-token");
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const reporting = installErrorReporting();

    reporting.reportRenderCrash(new TypeError("x is undefined"), "\n    at ChannelList");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/client-errors$/);
    expect(init.keepalive).toBe(true);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer signed-in-token");
    const sentReport = (JSON.parse(String(init.body)) as { errors: ClientErrorReport[] }).errors[0];
    expect(sentReport).toMatchObject({ kind: "render", message: "TypeError: x is undefined" });
    expect(sentReport.stack).toContain("at ChannelList");
    reporting.dispose();
  });
});

describe("error events", () => {
  it("reads a cross-origin script error by its message, not as \"null\"", () => {
    expect(errorEventDetails({ error: null, message: "Script error." })).toEqual({ message: "Script error.", stack: "" });
  });

  it("reads a real error by its name, message and stack", () => {
    const error = new TypeError("x is undefined");
    expect(errorEventDetails({ error, message: "ignored" })).toEqual({ message: "TypeError: x is undefined", stack: error.stack });
  });
});

describe("scrubbing", () => {
  it.each([
    ["token eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl x", "token [token] x"],
    ["Authorization: Bearer abc.def", "Authorization: Bearer [token]"],
    ["no user ali.veli@example.com", "no user [email]"],
    ["GET https://mqvi.net/f/a.png?token=s&exp=1 failed", "GET https://mqvi.net/f/a.png?[query] failed"],
    ["No session found for 9f3a1c2b4d5e6f70:0193f1e2-7a4b-4c3d-8e9f-001122334455", "No session found for [id]:[id]"],
    [
      "at f (file:///C:/Users/Ali Veli/AppData/Local/Programs/mqvi/dist/assets/index-x.js:1:2)",
      "at f (file:///C:/Users/[user]/AppData/Local/Programs/mqvi/dist/assets/index-x.js:1:2)",
    ],
    ["at g (/home/ali/mqvi/x.js:3:4)", "at g (/home/[user]/mqvi/x.js:3:4)"],
  ])("%s", (input, expected) => {
    expect(scrubText(input)).toBe(expected);
  });

  it("keeps the route's shape and drops its ids", () => {
    expect(scrubRoute("/channels/0193f1e2-7a4b-7c3d/12345678?tab=1#x")).toBe("/channels/:id/:id");
    expect(scrubRoute("/settings/profile")).toBe("/settings/profile");
  });
});

describe("createErrorReporter", () => {
  let sent: ClientErrorReport[][];
  const send = vi.fn(async (reports: ClientErrorReport[]) => {
    sent.push(reports);
  });
  const reporter = () => createErrorReporter(send, () => "1.1.0");

  beforeEach(() => {
    sent = [];
    send.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a report a moment after the error, scrubbed and stamped", () => {
    reporter().report("error", "failed for a@b.co", "Error\n    at x (app.js:1:2)");
    expect(send).not.toHaveBeenCalled();

    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toMatchObject({ kind: "error", message: "failed for [email]", platform: "web", app_version: "1.1.0" });
  });

  it("sends a render crash at once and alone, leaving queued reports to their batch", () => {
    const r = reporter();
    r.report("error", "earlier ws error", "");
    r.report("render", "TypeError: x is undefined", "", true);
    expect(sent).toEqual([[expect.objectContaining({ kind: "render" })]]);

    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    expect(sent[1]).toEqual([expect.objectContaining({ message: "earlier ws error" })]);
  });

  it("sends the same error once", () => {
    const r = reporter();
    for (let i = 0; i < 4; i++) r.report("error", "boom", "Error\n    at x (app.js:1:2)");
    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    expect(sent.flat()).toHaveLength(1);
  });

  it("sends a full batch at once and the rest after", () => {
    const r = reporter();
    for (let i = 0; i < 7; i++) r.report("error", `boom ${i}`, "");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(5);

    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    expect(sent.flat()).toHaveLength(7);
  });

  it("stops after a session's worth of different errors", () => {
    const r = reporter();
    for (let i = 0; i < 50; i++) r.report("error", `boom ${i}`, "");
    vi.advanceTimersByTime(FLUSH_DELAY_MS * 10);
    expect(sent.flat()).toHaveLength(20);
  });

  it("ignores noise nobody can act on", () => {
    const r = reporter();
    r.report("error", "ResizeObserver loop completed with undelivered notifications.", "");
    r.report("error", "Script error.", "");
    r.report("error", "boom", "Error\n    at chrome-extension://abc/content.js:1:1");
    vi.advanceTimersByTime(FLUSH_DELAY_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("drops a batch that cannot be delivered without throwing", async () => {
    const failing = createErrorReporter(async () => Promise.reject(new Error("offline")), () => "");
    failing.report("error", "boom", "");
    expect(() => vi.advanceTimersByTime(FLUSH_DELAY_MS)).not.toThrow();
  });
});
