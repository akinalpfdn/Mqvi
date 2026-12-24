/**
 * Signing out on a bad network. The app used to stay open until the server answered, with its outbox
 * already emptied: a message sent meanwhile was wiped with the session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { User } from "../types";

vi.mock("../i18n", () => ({
  default: { t: (k: string) => k, language: "en" },
  changeLanguage: vi.fn(),
  resolveLanguage: () => "en",
  SUPPORTED_LANGUAGES: { en: true, tr: true },
}));
const connection = vi.hoisted(() => ({ url: "" }));
vi.mock("../utils/constants", async (load) => ({
  ...await load<typeof import("../utils/constants")>(),
  get SERVER_URL() { return connection.url; },
}));

const { useAuthStore } = await import("./authStore");
const { useOutboxStore } = await import("./outboxStore");
const { usePreferencesStore } = await import("./preferencesStore");
const { useVoiceStore } = await import("./voiceStore");
const { announceVoiceLeave, forgetVoiceLeave } = await import("./shared/voiceLeaveOutbox");
const { useResetOnSignOut } = await import("../hooks/useResetOnSignOut");
const { getRefreshToken, setTokens } = await import("../api/client");
const { hangupGroupCall } = await import("../api/groupCalls");
const { cachedUserId, rememberCachedUser } = await import("../cache/cacheSession");

type Request = { path: string; method: string; body: Record<string, unknown>; auth: string | null };
type Network = "online" | "offline" | "dead" | "failing";

let network: Network;
let answered: Request[];
let hook: { unmount: () => void };

/** The platform's fetch: a dead network never settles, an aborted request rejects. Settings are slow to save. */
function fakeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new DOMException("aborted", "AbortError"));
    if (init.signal?.aborted) return aborted();
    init.signal?.addEventListener("abort", aborted, { once: true });
    if (network === "dead") return;
    setTimeout(() => {
      if (init.signal?.aborted) return;
      if (network !== "online") {
        if (network === "failing") return resolve(Response.json({ success: false }, { status: 503 }));
        return reject(new TypeError("Failed to fetch"));
      }
      answered.push({
        path: url.slice(url.indexOf("/api/") + 4),
        method: init.method ?? "GET",
        body: typeof init.body === "string" ? JSON.parse(init.body) : {},
        auth: new Headers(init.headers).get("Authorization"),
      });
      resolve(Response.json({ success: true, data: {} }));
    }, url.endsWith("/preferences") ? 400 : 50);
  });
}

const signedOutTokens = () => answered.filter((r) => r.path === "/auth/logout").map((r) => r.body.refresh_token);
const signIn = (name: string) => {
  setTokens(`${name}-access`, `${name}.refresh`, `${name}-file`);
  useAuthStore.setState({ user: { id: name, username: name } as User });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  localStorage.clear();
  connection.url = "";
  network = "online";
  answered = [];
  hook = renderHook(() => useResetOnSignOut());
  signIn("alice");
});

afterEach(async () => {
  // Let whatever a test left waiting finish, so nothing reaches the next one.
  network = "online";
  await vi.runAllTimersAsync();
  hook.unmount();
  forgetVoiceLeave();
  useVoiceStore.setState(useVoiceStore.getInitialState(), true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signing out", () => {
  it.each(["online", "offline", "dead", "failing"] as const)(
    "should leave no moment to send a message that would be lost when the network is %s", (state) => {
      network = state;

      void useAuthStore.getState().logout();

      expect(useAuthStore.getState().user).toBeNull();
      expect(getRefreshToken()).toBeNull();
    });

  it("should end the server session although the app drops its requests at sign-out", async () => {
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(signedOutTokens()).toEqual(["alice.refresh"]);
  });

  it.each(["offline", "dead", "failing"] as const)(
    "should end the server session once a network that was %s is back", async (state) => {
      network = state;
      void useAuthStore.getState().logout();
      await vi.advanceTimersByTimeAsync(20_000);

      network = "online";
      await vi.advanceTimersByTimeAsync(60_000);

      expect(signedOutTokens()).toEqual(["alice.refresh"]);
    });

  it("should end the server session when the network is back after a long time", async () => {
    network = "offline";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    network = "online";
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(signedOutTokens()).toEqual(["alice.refresh"]);
  });

  it("should end both sessions when two accounts signed out without a network", async () => {
    network = "offline";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(5_000);
    signIn("bob");
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(5_000);

    network = "online";
    await vi.advanceTimersByTimeAsync(60_000);

    expect(signedOutTokens().sort()).toEqual(["alice.refresh", "bob.refresh"]);
  });

  it("should end a session that was signed out while another sign-out was still waiting for its answer", async () => {
    network = "dead";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(5_000);
    network = "online";
    signIn("bob");
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(signedOutTokens().sort()).toEqual(["alice.refresh", "bob.refresh"]);
  });

  it("should end the old session and not the one of the account that signed in meanwhile", async () => {
    network = "dead";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(2_000);
    signIn("bob");

    network = "online";
    await vi.advanceTimersByTimeAsync(60_000);

    expect(signedOutTokens()).toEqual(["alice.refresh"]);
    expect(useAuthStore.getState().user?.id).toBe("bob");
    expect(getRefreshToken()).toBe("bob.refresh");
  });

  it("should keep a sign-out for the server it belongs to when the app moves to another one", async () => {
    connection.url = "https://first.example";
    signIn("alice");
    network = "offline";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(500);

    connection.url = "https://second.example";
    network = "online";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signedOutTokens()).toEqual([]);

    connection.url = "https://first.example";
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signedOutTokens()).toEqual(["alice.refresh"]);
  });

  it("should not forget another server's sign-out when this server has answered", async () => {
    connection.url = "https://first.example";
    signIn("alice");
    network = "offline";
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(500);

    connection.url = "https://second.example";
    network = "online";
    signIn("bob");
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signedOutTokens()).toEqual(["bob.refresh"]);

    connection.url = "https://first.example";
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signedOutTokens()).toEqual(["bob.refresh", "alice.refresh"]);
  });

  it("should not ask again once the server has answered", async () => {
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(signedOutTokens()).toHaveLength(1);
  });

  it("should save a setting changed right before it, while the session is still valid", async () => {
    usePreferencesStore.getState().set({ sidebar_expanded: false });

    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(answered.map((r) => [r.method, r.path])).toEqual([
      ["PATCH", "/users/me/preferences"], ["POST", "/auth/logout"],
    ]);
    expect(answered[0]).toMatchObject({ auth: "Bearer alice-access", body: { data: { sidebar_expanded: false } } });
  });

  it("should finish saving a setting that was already on its way", async () => {
    usePreferencesStore.getState().set({ sidebar_expanded: false });
    await vi.advanceTimersByTimeAsync(1_010);

    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(answered.map((r) => r.path)).toEqual(["/users/me/preferences", "/auth/logout"]);
  });

  it("should still tell the server that this app left its voice channel", async () => {
    useVoiceStore.setState({
      currentVoiceChannelId: "voice", serverVoiceOwnership: true,
      _onLeaveCallback: (reason) => announceVoiceLeave("voice", reason, "join"),
    });

    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(answered.find((r) => r.path === "/voice/leave")?.auth).toBe("Bearer alice-access");
  });

  it("should finish hanging up a group call that was already on its way", async () => {
    void hangupGroupCall("call", "key");

    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(answered.map((r) => r.path)).toContain("/calls/call/hangup");
  });

  it("should stop this device's push registration and forget its cached account at once", () => {
    localStorage.setItem("mqvi_push_token", "device-token");
    rememberCachedUser("alice");

    void useAuthStore.getState().logout();

    expect(localStorage.getItem("mqvi_push_token")).toBeNull();
    expect(cachedUserId()).toBeNull();
  });

  it("should sign out even if leaving the voice channel fails", async () => {
    useVoiceStore.setState({
      currentVoiceChannelId: "voice",
      _onLeaveCallback: () => { throw new Error("teardown failed"); },
    });

    await expect(useAuthStore.getState().logout()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(useAuthStore.getState().user).toBeNull();
    expect(signedOutTokens()).toEqual(["alice.refresh"]);
  });

  it("should ask the server once when it is triggered twice", async () => {
    void useAuthStore.getState().logout();
    void useAuthStore.getState().logout();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(signedOutTokens()).toEqual(["alice.refresh"]);
  });

  it("should leave no unsent message for the next account", () => {
    useOutboxStore.getState().add({
      nonce: "n", kind: "dm", conversationId: "d", content: "hi", files: [], attachments: [], replyToId: null,
      referencedMessage: null, createdAt: "2026-12-23T00:00:00Z", status: "failed", failure: "transient",
    });

    void useAuthStore.getState().logout();

    expect(useOutboxStore.getState().pendingByConversation).toEqual({});
  });
});
