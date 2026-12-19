/** Token registration retries, and never records a registration that did not happen. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { registerPushToken, bindRing, platform } = vi.hoisted(() => ({
  bindRing: vi.fn(async () => {}),
  platform: { current: "ios" },
  registerPushToken: vi.fn(async () => ({ success: true }) as { success: boolean; error?: string; data?: { id: string } }),
}));

let account = "alice";
let session = "first";
vi.mock("../api/client", () => ({
  getAccessToken: () => "a." + btoa(JSON.stringify({ user_id: account, sid: session })) + ".b",
}));
beforeEach(() => { account = "alice"; session = "first"; });

let server = "https://live.example";

vi.mock("../api/push", () => ({ registerPushToken, unregisterPushToken: vi.fn() }));
vi.mock("./constants", () => ({
  get SERVER_URL() {
    return server;
  },
  getCapacitorPlatform: () => platform.current,
}));

vi.mock("../native/callNotifications", () => ({ P2PCall: { bindRing } }));

import { syncPushToken, syncVoipToken, clearCachedPushToken, reassertPushTokens } from "./pushToken";

/** Runs the call to completion, stepping past the retry backoff without waiting for it. */
async function run(token: string): Promise<void> {
  const done = syncVoipToken(token);
  await vi.runAllTimersAsync();
  await done;
}

describe("syncVoipToken", () => {
  it("removes an invalidated PushKit token without disturbing the message token", async () => {
    await syncPushToken("message");
    await syncVoipToken("voice");
    await syncVoipToken("");
    expect(localStorage.getItem("mqvi_voip_token")).toBeNull();
    expect(localStorage.getItem("mqvi_push_token")).toBe("message");
    registerPushToken.mockClear();
    await syncVoipToken("voice");
    expect(registerPushToken).toHaveBeenCalledOnce();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    server = "https://live.example";
    registerPushToken.mockReset();
    registerPushToken.mockResolvedValue({ success: true, data: { id: "voip-id" } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("binds only VoIP, restores a cached binding and clears it on logout", async () => {
    bindRing.mockClear();
    await run("voip");
    await syncPushToken("alert");
    expect(bindRing).toHaveBeenCalledExactlyOnceWith({ server, registration: "voip-id", account: "alice" });
    await run("voip");
    expect(bindRing).toHaveBeenCalledTimes(2);
    clearCachedPushToken();
    expect(bindRing).toHaveBeenLastCalledWith({ server: undefined, registration: undefined });
  });

  it("does not rebind a late success after invalidation even when the device token returns", async () => {
    bindRing.mockClear();
    const first = syncVoipToken("same");
    clearCachedPushToken();
    const second = syncVoipToken("same");
    await Promise.all([first, second]);
    expect(registerPushToken).toHaveBeenCalledTimes(2);
    expect(bindRing.mock.calls).toEqual([
      [{ server: undefined, registration: undefined }],
      [{ server, registration: "voip-id", account: "alice" }],
    ]);
    account = "bob";
    await syncVoipToken("same");
    expect(bindRing).toHaveBeenLastCalledWith({ server, registration: "voip-id", account: "bob" });
  });

  it("should register once and skip a repeat for the same server", async () => {
    await run("tok-1");
    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(1);
  });

  it("does not reuse an old registration across accounts, session changes or missing ids", async () => {
    await run("same");
    session = "next";
    await run("same");
    account = "bob";
    await run("same");
    session = "";
    await run("same");
    await run("same");
    expect(registerPushToken).toHaveBeenCalledTimes(5);
  });

  it("drops an old retry when the login changes and registers the new owner", async () => {
    registerPushToken.mockResolvedValueOnce({ success: false });
    const pending = syncVoipToken("same");
    await vi.advanceTimersByTimeAsync(1);
    session = "replacement";
    await run("same");
    await pending;
    await run("same");
    expect(registerPushToken).toHaveBeenCalledTimes(2);
  });

  it("should retry until the server accepts the token", async () => {
    registerPushToken
      .mockResolvedValueOnce({ success: false, error: "network" })
      .mockResolvedValueOnce({ success: false, error: "503" })
      .mockResolvedValueOnce({ success: true });

    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(3);
  });

  it("should not record a registration that never succeeded, so a later attempt retries", async () => {
    registerPushToken.mockResolvedValue({ success: false, error: "down" });
    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(3);

    registerPushToken.mockResolvedValue({ success: true, data: { id: "voip-id" } });
    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(4);
  });

  it("should register again when the app is pointed at a different server", async () => {
    await run("tok-1");
    server = "https://test.example";
    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(2);
  });

  it("should register again after a token change", async () => {
    await run("tok-1");
    await run("tok-2");
    expect(registerPushToken).toHaveBeenCalledTimes(2);
  });

  it("should forget the record when the caches are cleared on a failed session restore", async () => {
    await run("tok-1");
    clearCachedPushToken();
    await run("tok-1");
    expect(registerPushToken).toHaveBeenCalledTimes(2);
  });
});

describe("reassertPushTokens", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    server = "https://live.example";
    registerPushToken.mockReset();
    registerPushToken.mockResolvedValue({ success: true, data: { id: "voip-id" } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A password change replaces this device's session and the server drops the tokens registered
  // under the old one, while the local cache still says they are current.
  it("should register again a token the cache already counts as registered", async () => {
    await run("voip-1");
    registerPushToken.mockClear();

    const done = reassertPushTokens();
    await vi.runAllTimersAsync();
    await done;

    expect(registerPushToken).toHaveBeenCalledWith(expect.objectContaining({ token: "voip-1", token_type: "apns_voip" }), expect.any(Function));
  });

  it("should do nothing on a device that never registered", async () => {
    const done = reassertPushTokens();
    await vi.runAllTimersAsync();
    await done;

    expect(registerPushToken).not.toHaveBeenCalled();
  });
});

it("binds Android notification actions to the accepted registration and clears it on sign-out", async () => {
  platform.current = "android";
  try {
    registerPushToken.mockResolvedValueOnce({ success: true, data: { id: "registration" } });
    await syncPushToken("device");
    expect(bindRing).toHaveBeenCalledWith({ server, registration: "registration", account: "alice" });
    clearCachedPushToken();
    expect(bindRing).toHaveBeenLastCalledWith({ server: undefined, registration: undefined });
  } finally {
    platform.current = "ios";
  }
});
