import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearTokens, getAccessToken, getRefreshToken, getFileToken, setTokens } from "./client";
import { migrateNativeSession } from "./sessionMigration";

const connection = vi.hoisted(() => ({ url: "https://live.example" }));
vi.mock("../utils/constants", async (load) => ({
  ...await load<typeof import("../utils/constants")>(),
  get SERVER_URL() { return connection.url; },
  get API_BASE_URL() { return connection.url + "/api"; },
}));
const sid = "0123456789abcdef";
const token = sid + "." + "a".repeat(64);
const proof = "9c0bc9b99db495c715117586f1640526cab3e86c43f7b74f5828ef46e1c98f9a";
const request = vi.fn();
const response = (data: unknown) => Response.json({ success: true, data });
const fresh = { access_token: "new", refresh_token: "rotated", file_token: "new-file" };

beforeEach(() => {
  localStorage.clear();
  connection.url = "https://live.example";
  localStorage.setItem("refresh_token", token);
  localStorage.setItem("access_token", "old");
  localStorage.setItem("file_token", "old-file");
  vi.spyOn(crypto, "getRandomValues").mockImplementation((value) => (value as Uint8Array).fill(1));
  vi.stubGlobal("fetch", request.mockReset());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("checks the shared Go vector before rotating once and exposing only new credentials", async () => {
  request.mockResolvedValueOnce(response({ proof })).mockResolvedValueOnce(response(fresh));
  expect(await migrateNativeSession()).toBe("continue");
  const [url, init] = request.mock.calls[0];
  expect(url).toBe(connection.url + "/api/auth/session-proof");
  expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
  expect(init.headers).not.toHaveProperty("Authorization");
  expect(JSON.parse(init.body)).toEqual({ sid, user_id: "", nonce: "01".repeat(32),
    proof: "7113a54c3a83f115610c5cce1835633dd161aafe1433f5af17d7d6dceea5c490" });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ refresh_token: token });
  expect([getAccessToken(), getRefreshToken(), getFileToken()]).toEqual(["new", "rotated", "new-file"]);
  for (const key of Object.keys(fresh)) expect(localStorage.getItem(key)).toBeNull();
  await migrateNativeSession();
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(["https://other.example", "https://live.example/test"])("rejects a proof relayed to %s", async (url) => {
  connection.url = url;
  request.mockResolvedValueOnce(response({ proof }));
  await migrateNativeSession();
  expect(request).toHaveBeenCalledOnce();
  expect(getAccessToken()).toBeNull();
  expect(localStorage.getItem("refresh_token")).toBe(token);
});

it.each(["", "http://live.example"])("leaves browser and insecure connections alone", async (url) => {
  connection.url = url;
  await migrateNativeSession();
  expect(request).not.toHaveBeenCalled();
});

it("recovers after a network failure, 429 and a lost rotation response", async () => {
  request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(response({ proof })).mockRejectedValueOnce(new Error("lost"));
  for (let i = 0; i < 3; i++) {
    expect(await migrateNativeSession()).toBe("retry");
    expect(localStorage.getItem("refresh_token")).toBe(token);
  }
  request.mockResolvedValueOnce(response({ proof })).mockResolvedValueOnce(response(fresh));
  await migrateNativeSession();
  expect(getRefreshToken()).toBe("rotated");
});

it.each(["missing route", "mismatched public base"])(
  "keeps legacy keys private after a %s and resumes after the server is corrected", async (failure) => {
    request.mockResolvedValueOnce(failure === "missing route"
      ? new Response(null, { status: 404 })
      : response({ proof: "" }));
    expect(await migrateNativeSession()).toBe("continue");
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][1].body).not.toContain(token);
    expect([getAccessToken(), getRefreshToken(), getFileToken()]).toEqual([null, null, null]);
    expect(localStorage.getItem("refresh_token")).toBe(token);

    request.mockResolvedValueOnce(response({ proof })).mockResolvedValueOnce(response(fresh));
    await migrateNativeSession();
    expect(getRefreshToken()).toBe("rotated");
    expect(localStorage.getItem("refresh_token")).toBeNull();
  },
);

it("never resurrects a session after the user has signed out", async () => {
  request.mockImplementationOnce(() => { clearTokens(); return response({ proof }); });
  expect(await migrateNativeSession()).toBe("superseded");
  expect(request).toHaveBeenCalledOnce();
  expect(getRefreshToken()).toBeNull();
});

it("does not overwrite a concurrent sign-in during rotation", async () => {
  request.mockResolvedValueOnce(response({ proof })).mockImplementationOnce(() => {
    setTokens("other", "other-session", "other-file");
    return response(fresh);
  });
  expect(await migrateNativeSession()).toBe("superseded");
  expect(getAccessToken()).toBe("other");
});

it("only uses the public account id for pre-family tokens", async () => {
  localStorage.setItem("access_token", "a." + btoa(JSON.stringify({ user_id: "user", username: "private" })) + ".b");
  localStorage.setItem("refresh_token", "b".repeat(64));
  request.mockResolvedValueOnce(response({ proof: "" }));
  await migrateNativeSession();
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({
    sid: "", user_id: "user", nonce: "01".repeat(32), proof: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(request).toHaveBeenCalledOnce();
});

it("keeps login hidden while offline and restores the outbox before confirming a single resumed session", async () => {
  const { useAuthStore } = await import("../stores/authStore");
  const { usePreferencesStore } = await import("../stores/preferencesStore");
  vi.spyOn(usePreferencesStore.getState(), "fetchAndApply").mockResolvedValue(undefined);
  const restore = vi.fn(async () => {
    expect(getAccessToken()).toBe("new");
    expect(request).toHaveBeenCalledTimes(3);
    return true;
  });
  const boot = () => useAuthStore.getState().initialize(restore);
  request.mockRejectedValueOnce(new Error("offline"));
  await boot();
  expect(useAuthStore.getState().isServerUnreachable).toBe(true);
  expect(restore).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(response({ proof })).mockResolvedValueOnce(response(fresh))
    .mockResolvedValueOnce(response({ id: "user", username: "fixture", language: "en" }));
  await Promise.all([boot(), boot()]);
  expect(restore).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(4);
  expect(request.mock.calls[3][1].headers.Authorization).toBe("Bearer new");
  expect(useAuthStore.getState()).toMatchObject({
    isServerUnreachable: false, isSessionConfirmed: true, user: { id: "user" },
  });
});
