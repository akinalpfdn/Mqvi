import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient, getAccessToken, getRefreshToken, getFileToken, setTokens } from "./client";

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
