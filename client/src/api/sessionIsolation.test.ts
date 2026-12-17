import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getCallToken } from "./voice";
import { apiClient, beginPasswordChange, abortSessionRequests, getAccessToken, getRefreshToken, getFileToken, setTokens } from "./client";

const connection = vi.hoisted(() => ({ url: "https://live.example" }));
vi.mock("../utils/constants", async (load) => ({
  ...await load<typeof import("../utils/constants")>(),
  get SERVER_URL() { return connection.url; },
  get API_BASE_URL() { return connection.url + "/api"; },
}));
const request = vi.fn();
beforeEach(() => {
  connection.url = "https://live.example";
  localStorage.clear();
  request.mockReset().mockResolvedValue(Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", request);
});
afterEach(() => vi.unstubAllGlobals());

const accessFor = (sid: string, user_id = "me", seconds = 900) =>
  "header." + btoa(JSON.stringify({ user_id, sid, exp: Math.floor(Date.now() / 1000) + seconds })) + ".sig";

it("retries a late native 401 with the same session's completed rotation", async () => {
  const old = accessFor("sid", "me", -30);
  const next = accessFor("sid");
  setTokens(old, "sid.old", "old-file");
  let finish!: (response: Response) => void;
  const late = new Promise<Response>((resolve) => { finish = resolve; });
  request.mockReturnValueOnce(late)
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: {
      access_token: next, refresh_token: "sid.next", file_token: "new-file",
    } }))
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  const slow = apiClient("/dms/d/messages");
  expect((await apiClient("/users/me")).success).toBe(true);
  finish(Response.json({}, { status: 401 }));
  expect((await slow).success).toBe(true);
  expect(request).toHaveBeenCalledTimes(5);
  expect(request.mock.calls[4][0]).toBe(connection.url + "/api/dms/d/messages");
  expect(request.mock.calls[4][1].headers.Authorization).toBe("Bearer " + next);
});

it.each([
  ["replacement login", accessFor("other"), "other.next"],
  ["different account", accessFor("sid", "other"), "sid.next"],
  ["mixed tokens", accessFor("sid"), "other.next"],
  ["expired rotation", accessFor("sid", "me", -20), "sid.next"],
])("does not replay a native request after %s", async (_, access, refresh) => {
  setTokens(accessFor("sid", "me", -30), "sid.old", "old-file");
  request.mockImplementationOnce(() => {
    setTokens(access, refresh, "other-file");
    return Response.json({}, { status: 401 });
  });
  expect((await apiClient("/messages", { method: "POST" })).success).toBe(false);
  expect(request).toHaveBeenCalledOnce();
});

it("never sends unbound or foreign credentials on startup, even on 401", async () => {
  localStorage.setItem("access_token", "legacy");
  localStorage.setItem("refresh_token", "legacy");
  expect(getAccessToken()).toBeNull();
  expect(getRefreshToken()).toBeNull();
  setTokens("access", "refresh", "file");
  expect(getFileToken()).toBe("file");
  connection.url += "/test";
  await apiClient("/users/me");
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][1].headers).not.toHaveProperty("Authorization");
  expect([getAccessToken(), getRefreshToken(), getFileToken()]).toEqual([null, null, null]);
});

it.each([200, 401])("a late refresh (%s) cannot overwrite or clear a replacement login", async (status) => {
  setTokens("old", "refresh", "file");
  request.mockResolvedValueOnce(Response.json({}, { status: 401 })).mockImplementationOnce(() => {
    setTokens("new", "other", "fresh");
    return Response.json({ success: true, data: { access_token: "stale" } }, { status });
  });
  await apiClient("/users/me");
  expect(request.mock.calls[1][1].redirect).toBe("error");
  expect(getAccessToken()).toBe("new");
  expect(getFileToken()).toBe("fresh");
});

it.each(["/auth/register", "/auth/restore", "/auth/reset-password", "/users/me/password", "/users/me/email", "/users/me"])(
  "prevents redirecting credentials on %s", async (endpoint) => {
    await apiClient(endpoint, { method: "POST", body: { password: "fixture" } });
    expect(request.mock.calls[0][1].redirect).toBe("error");
  },
);

it.each([401, 403])("retries only the call grant when password replacement finishes after HTTP %i", async (status) => {
  setTokens(accessFor("first"), "first.old", "old");
  const finish = beginPasswordChange();
  request.mockResolvedValueOnce(Response.json({}, { status }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { token: "grant" } }));
  const result = getCallToken("call", "app", new AbortController().signal);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(request).toHaveBeenCalledOnce();
  const next = accessFor("next");
  setTokens(next, "next.new", "file");
  finish(next);
  expect((await result).data?.token).toBe("grant");
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][0]).toBe(request.mock.calls[0][0]);
  expect(request.mock.calls[1][1].headers.Authorization).toBe("Bearer " + next);
});

it.each(["replaced", "failed", "logout", "cancelled", "other account", "other login", "ordinary request"])(
  "bounds admission retries for %s", async (scenario) => {
    const controller = new AbortController();
    setTokens(accessFor("before"), "before.old", "old");
    request.mockImplementation(() => Response.json({ success: false }, { status: 403 }));
    const result = scenario === "ordinary request" ? apiClient("/dms") : getCallToken("call", "app", controller.signal);
    const finish = beginPasswordChange();
    const next = accessFor("after", scenario === "other account" ? "other" : "me");
    if (scenario === "logout") abortSessionRequests();
    if (scenario === "cancelled") controller.abort();
    setTokens(next, "after.new", "file");
    finish(scenario === "failed" ? undefined : next);
    if (scenario === "other login") setTokens(accessFor("other"), "other.new", "file");
    expect((await result).success).toBe(false);
    expect(request).toHaveBeenCalledTimes(scenario === "replaced" ? 2 : 1);
  },
);
